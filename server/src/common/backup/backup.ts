import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Snapshots of the API's own files: the LAIS ledger and webhook outbox, the audit log and bookmarks.
 *
 * Safe while the API runs:
 * - The JSON stores are written atomically (temp file + rename), so each copy is a whole old or whole new file.
 * - Files are read with Node's own open, which on Windows lets the API keep replacing them while they are
 *   being read (the OS copy call can hold them and make the API's rename fail).
 * - The data folders are only read. A snapshot is built in "<name>.partial" and renamed when complete,
 *   so a folder named backup-<time> is always whole.
 */

export interface BackupSource {
  /** Folder name inside the snapshot, e.g. "lais". */
  name: string;
  dir: string;
}

export interface BackupFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface BackupResult {
  snapshot: string;
  createdAt: string;
  files: number;
  bytes: number;
  /** Data folders that do not exist yet (nothing to copy). */
  missing: string[];
  /** Runtime files left out on purpose (temp files, the webhook worker's lock). */
  skipped: string[];
  /** Older snapshots removed to keep BACKUP_KEEP. */
  removed: string[];
}

/** What the last run did, kept in BACKUP_DIR so the status check can report it. */
export interface BackupStatus {
  lastRunAt: string;
  lastRunOk: boolean;
  lastError: string | null;
  lastSuccessAt: string | null;
  lastSnapshot: string | null;
}

export const BACKUP_STATUS_FILE = "last-backup.json";
const SNAPSHOT = /^backup-\d{8}T\d{9}Z$/;
const PARTIAL = /^backup-\d{8}T\d{9}Z\.partial$/;
/** A leftover .partial folder older than this belongs to a run that died, not to one still running. */
const STALE_PARTIAL_MS = 24 * 60 * 60_000;

/** Runtime files that must not be restored: half-written temp files and the webhook worker's lock. */
const isRuntimeFile = (name: string) => name.endsWith(".tmp") || name === "worker.lock";

/** 2026-12-08T09:30:00.123Z → 20261208T093000123Z (sorts by time; milliseconds, so overlapping runs never collide). */
export const snapshotStamp = (d: Date) => d.toISOString().replace(/[-:.]/g, "");

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function isDirectory(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function copyTree(from: string, to: string, prefix: string, files: BackupFile[], skipped: string[]): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await copyTree(path.join(from, entry.name), path.join(to, entry.name), rel, files, skipped);
      continue;
    }
    if (!entry.isFile() || isRuntimeFile(entry.name)) {
      skipped.push(rel);
      continue;
    }
    let data: Buffer;
    try {
      data = await readFile(path.join(from, entry.name));
    } catch (error) {
      // Removed between listing and reading (e.g. a temp file renamed into place): nothing to keep.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (entry.name.endsWith(".json")) {
      try {
        JSON.parse(data.toString("utf8"));
      } catch {
        throw new Error(`${rel} is not valid JSON; the backup was stopped so a damaged file is not kept as the latest copy.`);
      }
    }
    await writeFile(path.join(to, entry.name), data);
    files.push({ path: rel, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") });
  }
}

/** Keep the newest `keep` snapshots; remove only folders this module created. */
async function prune(dest: string, keep: number, now: Date): Promise<string[]> {
  const removed: string[] = [];
  const entries = await readdir(dest, { withFileTypes: true });
  const snapshots = entries.filter((e) => e.isDirectory() && SNAPSHOT.test(e.name)).map((e) => e.name).sort().reverse();
  for (const name of snapshots.slice(keep)) {
    await rm(path.join(dest, name), { recursive: true, force: true });
    removed.push(name);
  }
  for (const e of entries) {
    if (!e.isDirectory() || !PARTIAL.test(e.name)) continue;
    const full = path.join(dest, e.name);
    if (now.getTime() - (await stat(full)).mtimeMs > STALE_PARTIAL_MS) {
      await rm(full, { recursive: true, force: true });
      removed.push(e.name);
    }
  }
  return removed;
}

/** The folders the API keeps its own state in (see README, Self-hosted deployment). */
export const backupSources = (c: { LAIS_DATA_DIR: string; AUDIT_DIR: string; BOOKMARKS_DIR: string }): BackupSource[] => [
  { name: "lais", dir: c.LAIS_DATA_DIR },
  { name: "audit", dir: c.AUDIT_DIR },
  { name: "bookmarks", dir: c.BOOKMARKS_DIR },
];

/** Why `dest` cannot hold backups of `sources` (null when it can). Nothing may be written there otherwise. */
export function backupLocationProblem(sources: BackupSource[], dest: string): string | null {
  const target = path.resolve(dest);
  if (new Set(sources.map((s) => s.name)).size !== sources.length) return "Backup source names must be unique.";
  for (const s of sources) {
    const dir = path.resolve(s.dir);
    if (inside(target, dir) || inside(dir, target)) return `BACKUP_DIR (${target}) must not be inside the data folder ${dir}, nor contain it.`;
  }
  return null;
}

export async function runBackup(options: { sources: BackupSource[]; dest: string; keep: number; now?: Date }): Promise<BackupResult> {
  const problem = backupLocationProblem(options.sources, options.dest);
  if (problem) throw new Error(problem);
  const dest = path.resolve(options.dest);
  const now = options.now ?? new Date();
  const sources = options.sources.map((s) => ({ name: s.name, dir: path.resolve(s.dir) }));

  const snapshot = `backup-${snapshotStamp(now)}`;
  const final = path.join(dest, snapshot);
  const partial = `${final}.partial`;
  if (await isDirectory(final)) throw new Error(`${final} already exists; run the backup again in a second.`);
  await mkdir(dest, { recursive: true });
  await rm(partial, { recursive: true, force: true });
  await mkdir(partial);

  const files: BackupFile[] = [];
  const skipped: string[] = [];
  const missing: string[] = [];
  try {
    for (const s of sources) {
      if (!(await isDirectory(s.dir))) {
        missing.push(s.name);
        continue;
      }
      await copyTree(s.dir, path.join(partial, s.name), s.name, files, skipped);
    }
    const manifest = {
      createdAt: now.toISOString(),
      sources: sources.map((s) => ({ ...s, present: !missing.includes(s.name) })),
      files,
      skipped,
      restore: "Stop the API, copy each folder back to its 'dir' above, then start the API.",
    };
    await writeFile(path.join(partial, "manifest.json"), JSON.stringify(manifest, null, 1));
    await rename(partial, final);
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }

  const removed = await prune(dest, options.keep, now);
  return { snapshot, createdAt: now.toISOString(), files: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0), missing, skipped, removed };
}

export async function readBackupStatus(dest: string): Promise<BackupStatus | null> {
  try {
    return JSON.parse(await readFile(path.join(path.resolve(dest), BACKUP_STATUS_FILE), "utf8")) as BackupStatus;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Record a run; a failure keeps the time of the last successful backup. */
export async function recordBackupRun(dest: string, run: { ok: boolean; at: string; snapshot?: string; error?: string }): Promise<BackupStatus> {
  const previous = await readBackupStatus(dest).catch(() => null);
  const status: BackupStatus = {
    lastRunAt: run.at,
    lastRunOk: run.ok,
    lastError: run.ok ? null : (run.error ?? "unknown error"),
    lastSuccessAt: run.ok ? run.at : (previous?.lastSuccessAt ?? null),
    lastSnapshot: run.ok ? (run.snapshot ?? null) : (previous?.lastSnapshot ?? null),
  };
  const file = path.join(path.resolve(dest), BACKUP_STATUS_FILE);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(status, null, 1));
  await rename(tmp, file);
  return status;
}
