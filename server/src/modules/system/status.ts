import type { BackupStatus } from "../../common/backup/backup.js";
import type { LedgerEntry } from "../lais/models/ledger-entry.model.js";
import type { OutboxEvent } from "../webhooks/domain/outbox.js";

/**
 * GET /api/system/status: one line per thing that can go wrong while nobody is looking.
 * critical = the API cannot do its job (HTTP 503); warning = someone should look today.
 * Backups and deliveries are never critical: they don't stop the API, so they must not page anyone at night.
 */

export type Level = "ok" | "warning" | "critical";
export interface Check {
  name: string;
  status: Level;
  detail: string;
}
export interface StatusReport {
  status: Level;
  time: string;
  checks: Check[];
}
export type ArcGisHealth = { reachable: boolean; version?: unknown; latencyMs?: number };
export interface FolderState {
  name: string;
  dir: string;
  state: "ok" | "absent" | "no-access";
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

export const LIMITS = {
  diskWarningBytes: GIB,
  diskCriticalBytes: 200 * MIB,
  /** Daily backups: a little over a day before it is late. */
  backupMaxAgeMs: 26 * HOUR,
  /** A notification or event still not delivered after this is worth a look. */
  stuckAfterMs: HOUR,
};

export const overall = (checks: Check[]): Level =>
  checks.some((c) => c.status === "critical") ? "critical" : checks.some((c) => c.status === "warning") ? "warning" : "ok";

export function ago(ms: number): string {
  if (ms < HOUR) return `${Math.max(0, Math.round(ms / MINUTE))} min ago`;
  if (ms < 48 * HOUR) return `${Math.round(ms / HOUR)} h ago`;
  return `${Math.round(ms / (24 * HOUR))} days ago`;
}

const bytes = (n: number) => (n >= GIB ? `${(n / GIB).toFixed(1)} GB` : `${Math.round(n / MIB)} MB`);
const names = (ids: string[]) => ids.slice(0, 5).join(", ") + (ids.length > 5 ? ` and ${ids.length - 5} more` : "");
const olderThan = (iso: string | null | undefined, ms: number, now: number) => !!iso && now - Date.parse(iso) > ms;

export function arcgisCheck(h: ArcGisHealth): Check {
  if (!h.reachable) return { name: "arcgis", status: "critical", detail: "ArcGIS Server does not answer: the map, editing and the LAIS API cannot work." };
  const facts = [h.version ? `version ${String(h.version)}` : "", h.latencyMs !== undefined ? `${h.latencyMs} ms` : ""].filter(Boolean);
  return { name: "arcgis", status: "ok", detail: `Reachable${facts.length ? ` (${facts.join(", ")})` : ""}.` };
}

export function dataFolderCheck(folders: FolderState[], freeBytes: number | null): Check {
  const name = "data_folders";
  const blocked = folders.filter((f) => f.state === "no-access");
  if (blocked.length) return { name, status: "critical", detail: `The API cannot read or write ${blocked.map((f) => `${f.name} (${f.dir})`).join(", ")}.` };
  if (freeBytes !== null && freeBytes < LIMITS.diskCriticalBytes) return { name, status: "critical", detail: `Only ${bytes(freeBytes)} free on the data disk; the ledger and audit log will soon fail to save.` };
  if (freeBytes !== null && freeBytes < LIMITS.diskWarningBytes) return { name, status: "warning", detail: `Only ${bytes(freeBytes)} free on the data disk.` };
  const absent = folders.filter((f) => f.state === "absent").map((f) => f.name);
  return { name, status: "ok", detail: `Readable and writable${freeBytes !== null ? `; ${bytes(freeBytes)} free` : ""}${absent.length ? `; not created yet: ${absent.join(", ")}` : ""}.` };
}

export function ledgerCheck(ledger: { entries: LedgerEntry[] } | { error: string }): Check {
  if ("error" in ledger) return { name: "lais_ledger", status: "critical", detail: `The LAIS transaction ledger cannot be read: ${ledger.error}. LAIS submissions and status calls fail.` };
  return { name: "lais_ledger", status: "ok", detail: `${ledger.entries.length} transaction(s) recorded.` };
}

/** GIS → LAIS "Edits done" notifications that will not arrive without someone acting. */
export function editsDoneCheck(entries: LedgerEntry[], enabled: boolean, now: number): Check {
  const name = "lais_edits_done";
  const by = (pick: (e: LedgerEntry) => boolean) => entries.filter(pick).map((e) => e.Transaction_ID);
  const failed = by((e) => e.editingDone?.status === "failed");
  const refused = by((e) => e.editingDone?.status === "refused");
  const slow = by((e) => (e.editingDone?.status === "retrying" || e.editingDone?.status === "sending") && olderThan(e.editingDone.firstAttemptAt ?? e.editingDone.requestedAt, LIMITS.stuckAfterMs, now));
  const problems = [
    failed.length ? `stopped retrying: ${names(failed)}` : "",
    refused.length ? `refused by LAIS: ${names(refused)}` : "",
    slow.length ? `still retrying after an hour: ${names(slow)}` : "",
  ].filter(Boolean);
  if (problems.length) return { name, status: "warning", detail: `Notifications to LAIS need attention (${problems.join("; ")}). An editor can send them again from LAIS transactions.` };
  return { name, status: "ok", detail: enabled ? "No notification needs attention." : "Switched off (LAIS_EDITING_DONE)." };
}

export function webhookCheck(enabled: boolean, outbox: { events: OutboxEvent[] } | { error: string } | null, now: number): Check {
  const name = "subdivision_webhook";
  if (!enabled || !outbox) return { name, status: "ok", detail: "Switched off (SUBDIVISION_WEBHOOK_ENABLED)." };
  if ("error" in outbox) return { name, status: "warning", detail: `The webhook outbox cannot be read: ${outbox.error}.` };
  const dead = outbox.events.filter((e) => e.status === "dead");
  const waiting = outbox.events.filter((e) => e.status === "pending" || e.status === "delivering");
  const late = waiting.filter((e) => olderThan(e.createdAt, LIMITS.stuckAfterMs, now));
  const problems = [
    dead.length ? `${dead.length} event(s) dead-lettered (${names(dead.map((e) => e.key))}); replay them with POST /api/webhooks/subdivision/events/{id}/replay` : "",
    late.length ? `${late.length} event(s) undelivered after an hour` : "",
  ].filter(Boolean);
  if (problems.length) return { name, status: "warning", detail: `${problems.join("; ")}.` };
  return { name, status: "ok", detail: `${waiting.length} waiting, ${outbox.events.filter((e) => e.status === "delivered").length} delivered.` };
}

export function backupCheck(backup: BackupStatus | null | { error: string }, now: number, locationProblem: string | null = null): Check {
  const name = "backup";
  if (locationProblem) return { name, status: "warning", detail: `Backups cannot run: ${locationProblem}` };
  if (backup === null)return { name, status: "warning", detail: "No backup has run yet. Schedule `npm run backup-data` (see README, Backups)." };
  if ("error" in backup) return { name, status: "warning", detail: `The backup status cannot be read: ${backup.error}.` };
  const lastGood = backup.lastSuccessAt ? `last good one ${ago(now - Date.parse(backup.lastSuccessAt))}` : "no good one yet";
  if (!backup.lastRunOk) return { name, status: "warning", detail: `The last backup (${ago(now - Date.parse(backup.lastRunAt))}) failed: ${backup.lastError}; ${lastGood}.` };
  if (!backup.lastSuccessAt || olderThan(backup.lastSuccessAt, LIMITS.backupMaxAgeMs, now)) return { name, status: "warning", detail: `Backups are late: ${lastGood}.` };
  return { name, status: "ok", detail: `Last backup ${ago(now - Date.parse(backup.lastSuccessAt))} (${backup.lastSnapshot}).` };
}
