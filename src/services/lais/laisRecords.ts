import { apiFetch } from "../api/apiClient";

/** The Records row of a LAIS transaction (server: POST /api/lais-records/start-editing). */
export interface LaisRecordPlan {
  /** False: the version is not a LAIS transaction's version. */
  lais_transaction: boolean;
  transaction_id: string | null;
  /** Subdivision, Merge, CorrectBoundaries or CreatePlot. Absent from a server that has not been updated: the version then stays read-only. */
  transaction_type?: string | null;
  /** The parcels the transaction was started for. */
  upis?: string[];
  /** The row to have in the version: its name and the transaction fields, by the Records table's field names. */
  record: { name: string; attributes: Record<string, unknown> } | null;
}

export const prepareLaisRecord = (versionName: string) =>
  apiFetch<LaisRecordPlan>("/lais-records/start-editing", { method: "POST", json: { version_name: versionName } });
