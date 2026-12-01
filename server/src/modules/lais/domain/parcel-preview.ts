import { toGeoJson, type GeoJsonPolygon } from "../../../common/utils/geojson.js";
import { unique } from "../../../common/utils/sql.js";
import { getEntry } from "../repositories/ledger.repository.js";
import { layerSchema, type LayerSchema } from "../repositories/plot-layer.repository.js";
import { ownedVersions } from "../repositories/version.repository.js";
import type { LedgerEntry } from "../models/ledger-entry.model.js";
import type { Attributes } from "../models/transaction.model.js";
import type { ParcelPreview, PreviewParcel, PreviewState, UpiStatus } from "../models/parcel-preview.model.js";
import { parcelBase, plots, workInVersion } from "./editing-done.js";
import { UPI_PATTERN } from "./submission-validator.js";
import { shortVersionName } from "./version-naming.js";

/**
 * A parcel preview: the parcels of a transaction as they were before the change (the transaction's parcels in
 * sde.DEFAULT) and as they are after it (the editor's saved work in the version, or, once posted, the official
 * parcels), with their UPIs. Read-only.
 */

export class PreviewError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PreviewError";
  }
}

type Row = { attributes: Attributes; geometry?: { rings?: number[][][] } };

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (list: PreviewParcel[]) => round2(list.reduce((t, p) => t + (p.area_sqm ?? 0), 0));

/** The UPI GIS holds for a new parcel, or the one reserved by an approval that is posting it. */
function upiOf(row: Row, schema: LayerSchema, entry: LedgerEntry): { UPI: string | null; status: UpiStatus } {
  const own = String(row.attributes[schema.fields.upi] ?? "").trim();
  if (UPI_PATTERN.test(own)) return { UPI: own, status: "assigned" };
  const ref = schema.globalIdField ? String(row.attributes[schema.globalIdField] ?? "").toUpperCase() : "";
  const planned = ref ? entry.approval?.upis.find((u) => u.parcel_ref.toUpperCase() === ref) : undefined;
  if (planned && UPI_PATTERN.test(planned.UPI)) return { UPI: planned.UPI, status: entry.approval?.status === "approved" ? "assigned" : "planned" };
  return { UPI: null, status: "pending" };
}

function toParcel(row: Row, schema: LayerSchema, entry: LedgerEntry, useAssigned: boolean): PreviewParcel {
  const base = parcelBase(schema, row.attributes);
  const { UPI, status } = useAssigned ? upiOf(row, schema, entry) : { UPI: base.UPI, status: (base.UPI ? "assigned" : "pending") as UpiStatus };
  const geometry: GeoJsonPolygon | null = toGeoJson(row.geometry);
  return { parcel_ref: schema.globalIdField ? String(row.attributes[schema.globalIdField] ?? "") || null : null, ...base, UPI, upi_status: status, geometry };
}

function bboxOf(parcels: PreviewParcel[]): ParcelPreview["bbox"] {
  const pts = parcels.flatMap((p) => (p.geometry ? (p.geometry.type === "Polygon" ? [p.geometry.coordinates] : p.geometry.coordinates).flat(2) : [])) as unknown as number[][];
  const xs = pts.map((p) => p[0]!).filter(Number.isFinite);
  const ys = pts.map((p) => p[1]!).filter(Number.isFinite);
  return xs.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : null;
}

const byObjectId = (oid: string) => (a: Row, b: Row) => Number(a.attributes[oid] ?? 0) - Number(b.attributes[oid] ?? 0);

export async function buildParcelPreview(token: string, transactionId: string): Promise<ParcelPreview> {
  const entry = await getEntry(transactionId);
  if (!entry) throw new PreviewError(404, "NOT_FOUND", "No recorded transaction has this Transaction_ID.");
  const schema = await layerSchema(token);
  const oid = schema.objectIdField;
  const f = schema.fields;
  const inPlace = entry.Transaction_Type === "CorrectBoundaries";
  const ours = new Set(entry.objectIds);
  const warnings: string[] = [];

  // Before: the transaction's parcels in sde.DEFAULT.
  const parentRows = entry.objectIds.length ? (await plots(token, schema, `${oid} IN (${entry.objectIds.join(",")})`, undefined, true)).sort(byObjectId(oid)) : [];

  // After.
  let state: PreviewState;
  let childRows: Row[] = [];
  let versionName: string | null = entry.versionName;
  if (entry.completion) {
    state = "posted";
    const ids = unique(entry.completion.parcelObjectIds);
    childRows = ids.length ? await plots(token, schema, `${oid} IN (${ids.join(",")})`, undefined, true) : [];
    if (inPlace) warnings.push("This boundary correction is posted, so the parcel in sde.DEFAULT already has the corrected boundary; the original boundary is not kept.");
  } else {
    const version = entry.versionName ? (await ownedVersions(token)).get(shortVersionName(entry.versionName).toLowerCase()) : undefined;
    if (entry.versionName && !version) {
      state = "closed";
      warnings.push(`The version ${entry.versionName} no longer exists and its change was not posted.`);
    } else if (!version) {
      state = "awaiting_edit";
      versionName = null;
    } else {
      const work = await workInVersion(token, schema, version, entry);
      const ids = unique(inPlace ? (work.changedIds.some((id) => ours.has(id)) ? entry.objectIds : []) : work.newIds);
      childRows = ids.length ? await plots(token, schema, `${oid} IN (${ids.join(",")}) AND ${f.retiredBy} IS NULL`, version.name, true) : [];
      state = childRows.length ? "proposed" : "awaiting_edit";
    }
  }
  childRows.sort(byObjectId(oid));

  const parents = parentRows.map((r) => toParcel(r, schema, entry, false));
  const children = childRows.map((r) => toParcel(r, schema, entry, true));

  if (state === "awaiting_edit") warnings.push("The GIS editor has not saved the work in the transaction's version yet, so there are no resulting parcels to show.");
  if (state === "proposed" && children.some((c) => c.upi_status === "pending")) warnings.push("Some resulting parcels have no UPI yet: GIS assigns them when the registrar approves.");
  if (state === "posted" && children.some((c) => !c.UPI)) warnings.push("Some resulting parcels have no UPI in GIS yet.");
  if (entry.Transaction_Type === "Subdivision" && children.length === 1) warnings.push("A subdivision must produce at least 2 parcels; only one is shown.");
  if (children.some((c) => c.area_sqm === null) || parents.some((p) => p.area_sqm === null)) warnings.push("Some parcels have no area in GIS.");
  const parentArea = sum(parents);
  const childArea = sum(children);
  if (children.length && parents.length && !inPlace && Math.abs(childArea - parentArea) > Math.max(1, parentArea * 0.005)) {
    warnings.push(`The resulting parcels total ${childArea} m² against ${parentArea} m² before: a difference of ${round2(childArea - parentArea)} m².`);
  }
  const missingShape = [...parents, ...children].filter((p) => !p.geometry).length;
  if (missingShape) warnings.push(`${missingShape} parcel(s) have no boundary and are not drawn.`);

  return {
    Transaction_ID: entry.Transaction_ID,
    Transaction_Type: entry.Transaction_Type,
    stage: state === "posted" ? "Posted" : state === "closed" ? "Closed" : "InReview",
    state,
    version_name: versionName,
    parent_parcels: parents,
    child_parcels: children,
    totals: { parent_area_sqm: parentArea, child_area_sqm: childArea, difference_sqm: round2(childArea - parentArea) },
    bbox: bboxOf([...parents, ...children]),
    warnings,
    generated_at: new Date().toISOString(),
  };
}
