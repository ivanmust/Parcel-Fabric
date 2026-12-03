/**
 * What an editor may do in the version of a LAIS transaction. Pure rules (no map, no server), so they are
 * easy to test; transactionScope.ts reads the parcels and applies them.
 *
 * A LAIS version exists for ONE transaction: one kind of edit (its type) on the parcels it was started for
 * (its UPIs). Everything else in the version is off limits, even though ArcGIS itself would allow it:
 *
 *   Subdivision        divide the listed parcel (by area, width or a drawn line)
 *   Merge              merge the listed parcels
 *   CorrectBoundaries  change the listed parcels
 *   CreatePlot         create new parcels (listed parcels may be changed too)
 *
 * Parcels the transaction's own record created (the parts of a subdivision, the merged parcel, a new
 * plot) are the transaction's work: they may be given their UPI and attributes, whatever the type.
 */

export const TRANSACTION_TYPES = ["Subdivision", "Merge", "CorrectBoundaries", "CreatePlot"] as const;
export type TransactionType = (typeof TRANSACTION_TYPES)[number];

/** What the transaction was started for, from the LAIS ledger (server: POST /api/lais-records/start-editing). */
export interface TransactionScope {
  versionGuid: string;
  /** Fully qualified version name, as ArcGIS knows it. */
  versionName: string;
  transactionId: string;
  type: string;
  upis: string[];
  /** The Records row named after the version: the only record this version may be edited under. */
  recordName: string | null;
}

/** An edit to parcels, by what it does to them. */
export type ParcelOperation =
  | "divide" //        Parcel Fabric divide (by area, width, bearing)
  | "manual-split" //  cut one parcel with a drawn line
  | "merge" //         Parcel Fabric merge
  | "create-parcel" // add a new parcel
  | "modify-target" // change a parcel the transaction was started for
  | "delete-own" //    delete a parcel the transaction's own record created
  | "retire"; //       set parcels historic without an operation of the transaction

export const OPERATION_LABEL: Record<ParcelOperation, string> = {
  divide: "Dividing a parcel",
  "manual-split": "Splitting a parcel with a drawn line",
  merge: "Merging parcels",
  "create-parcel": "Creating a parcel",
  "modify-target": "Changing an existing parcel",
  "delete-own": "Deleting a parcel",
  retire: "Retiring a parcel",
};

const ALLOWED: Record<TransactionType, readonly ParcelOperation[]> = {
  Subdivision: ["divide", "manual-split"],
  Merge: ["merge"],
  CorrectBoundaries: ["modify-target"],
  CreatePlot: ["create-parcel", "modify-target", "delete-own"],
};

/** What each type is for, in words an editor reads. */
export const TYPE_SUMMARY: Record<TransactionType, string> = {
  Subdivision: "Subdivide the parcel, then give each new parcel its UPI.",
  Merge: "Merge the listed parcels, then give the merged parcel its UPI.",
  CorrectBoundaries: "Correct the boundaries of the listed parcels.",
  CreatePlot: "Create the new plot(s) and give each its UPI.",
};

export const isKnownType = (type: string | null | undefined): type is TransactionType => TRANSACTION_TYPES.some((t) => t === type);

export function allowedOperations(type: string): readonly ParcelOperation[] {
  return isKnownType(type) ? ALLOWED[type] : [];
}

const listWords = (items: string[]) => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The only edits this transaction allows, in words. */
export function permittedWork(scope: Pick<TransactionScope, "type">): string {
  if (!isKnownType(scope.type)) return "nothing (its transaction type is not recognised)";
  return TYPE_SUMMARY[scope.type].replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase());
}

/** Why this kind of edit is not allowed in the transaction's version, or null. */
export function operationProblem(scope: Pick<TransactionScope, "type" | "transactionId">, op: ParcelOperation): string | null {
  if (allowedOperations(scope.type).includes(op)) return null;
  const head = `This version belongs to the ${scope.type} transaction ${scope.transactionId}. ${OPERATION_LABEL[op]} is not part of it.`;
  return isKnownType(scope.type) ? `${head} Only this is allowed here: ${lower(TYPE_SUMMARY[scope.type])}` : `${head} Its transaction type is not recognised, so nothing can be edited.`;
}

/** A parcel as the rules see it. */
export interface ParcelFacts {
  objectId: number;
  upi: string | null;
  /** Created by the transaction's record (or added in this edit session, before it was stamped). */
  own: boolean;
  /** Historic: retired by a record. */
  retired: boolean;
}

/** Operations that may also be applied to the parcels the transaction's own record created. */
const OWN_PARCELS_OK: ReadonlySet<ParcelOperation> = new Set<ParcelOperation>(["modify-target", "divide", "manual-split", "delete-own"]);

const name = (p: ParcelFacts) => p.upi || `a parcel without UPI (OBJECTID ${p.objectId})`;

export const isTargetUpi = (scope: Pick<TransactionScope, "upis">, upi: string | null | undefined) => !!upi && scope.upis.includes(upi.trim());

function parcelAllowed(scope: TransactionScope, op: ParcelOperation, p: ParcelFacts): boolean {
  if (op === "delete-own") return p.own;
  if (p.retired) return false;
  if (p.own && OWN_PARCELS_OK.has(op)) return true;
  return isTargetUpi(scope, p.upi);
}

/**
 * Why `op` may not be done to these parcels in the transaction's version, or null. Both rules apply: the
 * transaction's type allows the operation, and every parcel is one the transaction is about.
 */
export function parcelsProblem(scope: TransactionScope, op: ParcelOperation, parcels: ParcelFacts[]): string | null {
  const byType = operationProblem(scope, op);
  if (byType) return byType;
  if (op === "create-parcel") return null;
  const refused = parcels.filter((p) => !parcelAllowed(scope, op, p));
  if (!refused.length) return null;
  const others = refused.map(name);
  const upis = scope.upis.length ? listWords(scope.upis) : "no existing parcel";
  if (op === "delete-own") return `Only parcels created by this transaction's record can be deleted here, not ${listWords(others)}.`;
  return `${listWords(others)} ${refused.length > 1 ? "are" : "is"} not part of the ${scope.type} transaction ${scope.transactionId}. This version may only edit ${upis}${scope.type === "Subdivision" || scope.type === "Merge" ? " and the parcels this transaction creates" : ""}.`;
}

/**
 * Why these parcels may not be changed (attributes or shape) in the transaction's version, or null. The
 * transaction's own parcels always may; any other parcel only when the type allows changing existing
 * parcels and it is one the transaction was started for.
 */
export function updatesProblem(scope: TransactionScope, parcels: ParcelFacts[]): string | null {
  const existing = parcels.filter((p) => !p.own || p.retired);
  return existing.length ? parcelsProblem(scope, "modify-target", existing) : null;
}

/** The kinds of feature in a Parcel Fabric besides the parcels and the records. */
export type DependentRole = "parcel-line" | "points" | "connection-lines";

/**
 * How edits to a parcel's lines, points and connection lines are judged:
 * - `deny`: not part of the transaction (a Subdivision and a Merge change them only through the Parcel
 *   Fabric operation itself);
 * - `spatial`: only where they touch the listed parcels (a boundary correction moves its own lines and points);
 * - `own`: new ones may be added, existing ones changed only if the transaction's record created them.
 */
export type DependentRule = { rule: "deny"; message: string } | { rule: "spatial" } | { rule: "own" };

export function dependentRule(scope: Pick<TransactionScope, "type" | "transactionId">): DependentRule {
  if (scope.type === "CorrectBoundaries") return { rule: "spatial" };
  if (scope.type === "CreatePlot") return { rule: "own" };
  const what = isKnownType(scope.type)
    ? `A ${scope.type} changes parcel lines and points only through the ${scope.type === "Merge" ? "merge" : "division"} itself.`
    : "Its transaction type is not recognised, so nothing can be edited.";
  return { rule: "deny", message: `This version belongs to the ${scope.type} transaction ${scope.transactionId}. ${what}` };
}

/** Whether a version name's own scope is the current one: the scope applies only to the version it was read for. */
export const scopeApplies = (scope: Pick<TransactionScope, "versionGuid"> | null, currentGuid: string | null | undefined): boolean =>
  !!scope && !!currentGuid && scope.versionGuid.replace(/[{}]/g, "").toUpperCase() === currentGuid.replace(/[{}]/g, "").toUpperCase();
