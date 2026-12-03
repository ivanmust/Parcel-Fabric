import { executeForCount, executeQueryJSON } from "@arcgis/core/rest/query.js";
import * as intersectsOperator from "@arcgis/core/geometry/operators/intersectsOperator.js";
import * as unionOperator from "@arcgis/core/geometry/operators/unionOperator.js";
import { fromJSON as geometryFromJSON } from "@arcgis/core/geometry/support/jsonUtils.js";
import type { GeometryUnion } from "@arcgis/core/unionTypes.js";
import { layerRegistry, type ServiceLayerInfo } from "../layers/layerRegistry";
import { hasField, sessionQuery, sessionRows, sqlList } from "../layers/query";
import { ensureProjection, project } from "../geometry/coordinates";
import { useEditing } from "../../stores/editingStore";
import {
  dependentRule,
  operationProblem,
  parcelsProblem,
  scopeApplies,
  updatesProblem,
  type ParcelFacts,
  type ParcelOperation,
  type TransactionScope,
} from "./transactionRules";

/**
 * Enforcement of a LAIS transaction's limits (see transactionRules) on the map and the services.
 *
 * Three layers, so no route around them:
 *  - the editing tools say no before they start (commandProblem, assertParcelOperation, editorLayerFlags);
 *  - the Parcel Fabric operations check the parcels they are about to change (parcelFabricService);
 *  - every applyEdits request is checked just before it is sent (transactionGuard → editRequestProblem), so the
 *    Editor's forms, the attribute table and any other code are held to the same rules.
 */

/** The scope of the version being edited, or null (any other version). */
export function activeScope(): TransactionScope | null {
  const s = useEditing.getState();
  return scopeApplies(s.transactionScope, s.current?.guid) ? s.transactionScope : null;
}

const normGuid = (g: unknown) => String(g ?? "").replace(/[{}]/g, "").toLowerCase();

// ------------------------------------------------------------------------------ the transaction's own work
/** Objects added in this edit session, by layer: until the record is stamped on them, they are still the transaction's own. */
const addedHere = new Map<string, Set<number>>();

export const resetSessionAdds = () => addedHere.clear();

window.addEventListener("ps:features-edited", (ev) => {
  const { layerKey, edits } = (ev as CustomEvent).detail as { layerKey: string; edits: { addedFeatures: { objectId?: number | null; error?: unknown }[] } };
  const ids = edits.addedFeatures.filter((r) => !r.error && typeof r.objectId === "number").map((r) => r.objectId as number);
  if (!ids.length) return;
  const set = addedHere.get(layerKey) ?? new Set<number>();
  ids.forEach((id) => set.add(id));
  addedHere.set(layerKey, set);
});

/** The transaction's record (the only one the version may be edited under), once it is the active record. */
function recordGuid(scope: TransactionScope): string | null {
  const record = useEditing.getState().activeRecord;
  return record && record.name === scope.recordName ? normGuid(record.globalId) : null;
}

const str = (v: unknown) => (v == null || v === "" ? null : String(v));

/** Object ids of this layer's features that the transaction's own record created. */
async function ownIds(scope: TransactionScope, info: ServiceLayerInfo, ids: number[]): Promise<Set<number>> {
  const own = new Set<number>();
  if (!ids.length) return own;
  const guid = recordGuid(scope);
  const oid = info.layer.objectIdField;
  const rows = hasField(info.layer, "createdbyrecord") ? await sessionRows(info, { objectIds: ids, outFields: [oid, "createdbyrecord"] }) : [];
  const unstamped = addedHere.get(info.key);
  for (const r of rows) {
    const id = r[oid] as number;
    const created = str(r.createdbyrecord);
    if ((guid && created && normGuid(created) === guid) || (!created && unstamped?.has(id))) own.add(id);
  }
  return own;
}

/** The parcels as the transaction's rules see them (current and historic, at the edit session's moment). */
export async function describeParcels(scope: TransactionScope, objectIds: number[]): Promise<ParcelFacts[]> {
  const ids = [...new Set(objectIds)];
  if (!ids.length) return [];
  const info = layerRegistry.requireRole("parcel-polygon");
  const oid = info.layer.objectIdField;
  const rows = new Map((await sessionRows(info, { objectIds: ids, outFields: [oid, "name", "createdbyrecord", "retiredbyrecord"] })).map((r) => [r[oid] as number, r]));
  const own = await ownIds(scope, info, ids);
  return ids.map((id) => ({ objectId: id, upi: str(rows.get(id)?.name)?.trim() ?? null, own: own.has(id), retired: !!str(rows.get(id)?.retiredbyrecord) }));
}

// ------------------------------------------------------------------------------------ operations in progress
let running: ParcelOperation | null = null;

/**
 * Run a multi-step operation of the transaction. While it runs, the edits it makes itself (the part a manual
 * split adds, and removes again if the cut fails) are let through.
 */
export async function withOperation<T>(op: ParcelOperation, fn: () => Promise<T>): Promise<T> {
  const before = running;
  running = op;
  try {
    return await fn();
  } finally {
    running = before;
  }
}

// -------------------------------------------------------------------------------------------- tool checks
/** Throws unless this transaction's version may do `op` to these parcels (always, in any other version). */
export async function assertParcelOperation(op: ParcelOperation, objectIds: number[]): Promise<void> {
  const scope = activeScope();
  if (!scope) return;
  const byType = operationProblem(scope, op);
  if (byType) throw new Error(byType);
  if (op === "create-parcel") return;
  const problem = parcelsProblem(scope, op, await describeParcels(scope, objectIds));
  if (problem) throw new Error(problem);
}

/** Throws unless this transaction's version may do `op` at all (no parcel is named yet). */
export function assertOperation(op: ParcelOperation): void {
  const scope = activeScope();
  const problem = scope ? operationProblem(scope, op) : null;
  if (problem) throw new Error(problem);
}

/** Why a toolbar edit command is not available in this transaction's version, or null. Parcels are checked when it runs. */
export function commandProblem(command: "create" | "modify" | "split" | "merge" | "delete"): string | null {
  const scope = activeScope();
  if (!scope) return null;
  switch (command) {
    case "create":
      return operationProblem(scope, "create-parcel");
    case "split":
      return operationProblem(scope, "divide");
    case "merge":
      return operationProblem(scope, "merge");
    case "delete":
      return operationProblem(scope, "delete-own");
    case "modify":
      return null;
  }
}

/** Throws when the transaction's version does not allow an Editor workflow on these features. */
export async function assertEditorWorkflow(command: "create" | "modify" | "split" | "merge", info: ServiceLayerInfo | undefined, objectIds: number[]): Promise<void> {
  const scope = activeScope();
  if (!scope) return;
  if (command === "split" || command === "merge") {
    // Parcels are divided and merged by Parcel Fabric operations; the Editor's own split and merge are not part of a transaction.
    throw new Error(`This version is limited to its ${scope.type} transaction: ${command === "split" ? "divide" : "merge"} parcels with the ${command === "split" ? "Divide parcel" : "Merge parcels"} tool, not the Editor.`);
  }
  if (command === "create") {
    // New features are made only for a new plot (CreatePlot); the layer is chosen inside the Editor, which offers only what editorLayerFlags allows.
    assertOperation("create-parcel");
    return;
  }
  if (!info) return;
  if (info.fabricRole === "parcel-polygon") {
    const problem = updatesProblem(scope, await describeParcels(scope, objectIds));
    if (problem) throw new Error(problem);
    return;
  }
  const flags = editorLayerFlags(info);
  if (flags && !flags.updateEnabled) throw new Error(`${info.name} can't be changed in this version: it is limited to the ${scope.type} transaction ${scope.transactionId}.`);
}

/** What the Editor may offer on a layer in this transaction's version (null in any other version). */
export function editorLayerFlags(info: ServiceLayerInfo): { enabled: boolean; addEnabled: boolean; updateEnabled: boolean; deleteEnabled: boolean } | null {
  const scope = activeScope();
  if (!scope) return null;
  const off = { enabled: false, addEnabled: false, updateEnabled: false, deleteEnabled: false };
  switch (info.fabricRole) {
    case "parcel-polygon":
      // Changes are checked parcel by parcel; parcels are never deleted by the Editor (see Delete in the toolbar).
      return { enabled: true, addEnabled: !operationProblem(scope, "create-parcel"), updateEnabled: true, deleteEnabled: false };
    case "parcel-line":
    case "points":
    case "connection-lines": {
      const rule = dependentRule(scope);
      return rule.rule === "deny" ? off : { enabled: true, addEnabled: true, updateEnabled: true, deleteEnabled: true };
    }
    default:
      return off;
  }
}

// ------------------------------------------------------------------------------------- applyEdits requests
export interface FeatureJson {
  attributes?: Record<string, unknown>;
  geometry?: Record<string, unknown>;
}

export interface LayerEdits {
  adds: FeatureJson[];
  updates: FeatureJson[];
  /** Object ids; null when the request's list could not be read (refused). */
  deletes: number[] | null;
}

const attribute = (attrs: Record<string, unknown> | undefined, field: string): unknown => {
  const key = attrs && Object.keys(attrs).find((k) => k.toLowerCase() === field.toLowerCase());
  return key === undefined ? undefined : attrs![key];
};

const updatedIds = (info: ServiceLayerInfo, updates: FeatureJson[]): number[] | null => {
  const ids = updates.map((f) => Number(attribute(f.attributes, info.layer.objectIdField)));
  return ids.every((id) => Number.isInteger(id)) ? ids : null;
};

const UNREADABLE = "This edit could not be checked against the LAIS transaction of this version, so it was not sent.";

/** The listed parcels' shape (current parcels only), in the parcel layer's coordinate system; null when there is none. */
async function targetShape(scope: TransactionScope): Promise<GeometryUnion | null> {
  if (!scope.upis.length) return null;
  const info = layerRegistry.requireRole("parcel-polygon");
  const query = sessionQuery(info, {
    where: `retiredbyrecord IS NULL AND name IN (${sqlList(scope.upis)})`,
    returnGeometry: true,
    outFields: [],
    outSpatialReference: info.layer.spatialReference,
  });
  const shapes = (await executeQueryJSON(info.url, query)).features.map((f) => f.geometry).filter((g): g is NonNullable<typeof g> => !!g);
  return shapes.length ? ((unionOperator.executeMany(shapes as GeometryUnion[]) as GeometryUnion | null | undefined) ?? null) : null;
}

async function parcelEditsProblem(scope: TransactionScope, info: ServiceLayerInfo, edits: LayerEdits): Promise<string | null> {
  if (edits.adds.length) {
    // The only parcel a transaction adds by hand is a new plot; a manual split adds the part it cuts off.
    const problem = operationProblem(scope, running === "manual-split" ? "manual-split" : "create-parcel");
    if (problem) return problem;
  }
  if (edits.updates.length) {
    const ids = updatedIds(info, edits.updates);
    if (!ids) return UNREADABLE;
    const problem = updatesProblem(scope, await describeParcels(scope, ids));
    if (problem) return problem;
  }
  if (edits.deletes?.length) {
    const facts = await describeParcels(scope, edits.deletes);
    // A failed manual split takes its added part out again: that is the transaction's own work.
    const problem = running === "manual-split" ? (facts.every((p) => p.own) ? null : "Only the part added by this split can be removed.") : parcelsProblem(scope, "delete-own", facts);
    if (problem) return problem;
  }
  return null;
}

async function recordEditsProblem(scope: TransactionScope, info: ServiceLayerInfo, edits: LayerEdits): Promise<string | null> {
  const record = useEditing.getState().activeRecord;
  const nameField = info.layer.displayField ?? "name";
  const only = `Only the record of this transaction (${scope.recordName ?? "named after the version"}) can be used in this version.`;
  if (edits.adds.some((f) => str(attribute(f.attributes, nameField)) !== scope.recordName)) return only;
  if (edits.updates.length) {
    const ids = updatedIds(info, edits.updates);
    if (!ids) return UNREADABLE;
    if (!record || record.name !== scope.recordName || ids.some((id) => id !== record.objectId)) return only;
  }
  if (edits.deletes?.length) return `The record of a LAIS transaction can't be deleted: ${only}`;
  return null;
}

async function dependentEditsProblem(scope: TransactionScope, info: ServiceLayerInfo, edits: LayerEdits): Promise<string | null> {
  const rule = dependentRule(scope);
  if (rule.rule === "deny") return rule.message;
  const changed = [...(updatedIds(info, edits.updates) ?? [])];
  if (edits.updates.length && changed.length !== edits.updates.length) return UNREADABLE;
  const removed = edits.deletes ?? [];

  if (rule.rule === "own") {
    // A new plot's lines and points are the transaction's to add; existing ones only if its record made them.
    const ids = [...changed, ...removed];
    const own = await ownIds(scope, info, ids);
    const foreign = ids.filter((id) => !own.has(id));
    return foreign.length ? `${info.name} #${foreign[0]} was not created by this transaction (${scope.transactionId}), so it can't be changed here.` : null;
  }

  // CorrectBoundaries: the lines and points of the listed parcels.
  const target = await targetShape(scope);
  const outside = `${info.name} outside the parcels of this ${scope.type} transaction (${scope.upis.join(", ") || "none"}) can't be changed here.`;
  if (!target) return outside;
  if (edits.adds.length) {
    await ensureProjection();
    for (const f of edits.adds) {
      const raw = f.geometry ? geometryFromJSON(f.geometry) : null;
      const geometry = raw ? project(raw as GeometryUnion, target.spatialReference!) : null;
      if (!geometry || !intersectsOperator.execute(target, geometry)) return outside;
    }
  }
  const stored = [...changed, ...removed];
  if (stored.length) {
    const inside = await executeForCount(info.url, sessionQuery(info, { objectIds: stored, geometry: target, spatialRelationship: "intersects" }));
    if (inside !== new Set(stored).size) return outside;
  }
  return null;
}

/** Why an applyEdits to one service layer must not be sent, or null. Always null outside a LAIS transaction's version. */
export async function editRequestProblem(layerId: number, edits: LayerEdits): Promise<string | null> {
  const scope = activeScope();
  if (!scope) return null;
  if (edits.deletes === null) return UNREADABLE;
  if (!edits.adds.length && !edits.updates.length && !edits.deletes.length) return null;
  const info = layerRegistry.fabricLayers().find((i) => i.serviceLayerId === layerId);
  if (!info) return `This version is limited to its ${scope.type} transaction: layer ${layerId} can't be edited here.`;
  switch (info.fabricRole) {
    case "parcel-polygon":
      return parcelEditsProblem(scope, info, edits);
    case "records":
      return recordEditsProblem(scope, info, edits);
    case "parcel-line":
    case "points":
    case "connection-lines":
      return dependentEditsProblem(scope, info, edits);
    default:
      return `This version is limited to its ${scope.type} transaction: ${info.name} can't be edited here.`;
  }
}
