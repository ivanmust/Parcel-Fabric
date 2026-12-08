/**
 * Snapshot the API's data folders (LAIS ledger and webhook outbox, audit log, bookmarks) into BACKUP_DIR.
 * Safe while the API runs; it never writes to the data folders. Run from the server folder:
 *   npm run backup-data            (after npm run build; uses dist/)
 * Exit code 1 on failure, so a scheduled task shows it. GET /api/system/status reports the last run.
 */
import path from "node:path";
import { config } from "../config/env.js";
import { backupLocationProblem, backupSources, recordBackupRun, runBackup } from "../common/backup/backup.js";

const dest = path.resolve(config.BACKUP_DIR);
const sources = backupSources(config);

async function main() {
  const result = await runBackup({ sources, dest, keep: config.BACKUP_KEEP });
  await recordBackupRun(dest, { ok: true, at: result.createdAt, snapshot: result.snapshot });
  const notes = [
    result.missing.length ? `not created yet: ${result.missing.join(", ")}` : "",
    result.removed.length ? `removed ${result.removed.length} older snapshot(s)` : "",
  ].filter(Boolean);
  console.log(`Backup written: ${path.join(dest, result.snapshot)} (${result.files} files, ${result.bytes} bytes)${notes.length ? `; ${notes.join("; ")}` : ""}`);
}

main().catch(async (err: Error) => {
  // A misplaced BACKUP_DIR (inside a data folder) gets nothing written to it; the status check reports it instead.
  if (!backupLocationProblem(sources, dest)) {
    await recordBackupRun(dest, { ok: false, at: new Date().toISOString(), error: err.message }).catch(() => undefined);
  }
  console.error(`Backup failed: ${err.message}`);
  process.exit(1);
});
