/**
 * Backups (npm run backup-data) and the operational status check (GET /api/system/status).
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { LedgerEntry } from "../src/modules/lais/models/ledger-entry.model.js";
import type { OutboxEvent } from "../src/modules/webhooks/domain/outbox.js";

const KEY = "test-status-key-0123456789abcdef0123456789abcdef";
const SERVER = "https://fake-gis.test/server";
const root = mkdtempSync(path.join(tmpdir(), "backup-status-"));
const dataDir = path.join(root, "data");

Object.assign(process.env, {
  NODE_ENV: "test",
  LOG_LEVEL: "fatal",
  PORTAL_URL: "https://fake-gis.test/portal",
  ARCGIS_SERVER_URL: SERVER,
  LAIS_API_KEY: KEY,
  API_DOCS: "false",
  LAIS_DATA_DIR: path.join(dataDir, "lais"),
  AUDIT_DIR: path.join(dataDir, "audit"),
  BOOKMARKS_DIR: path.join(dataDir, "bookmarks"),
  BACKUP_DIR: path.join(root, "backups"),
});

type Backup = typeof import("../src/common/backup/backup.js");
type Status = typeof import("../src/modules/system/status.js");
let backup: Backup;
let status: Status;

/** A data tree like server/data, with the runtime files a backup must leave out. */
function seed(dir: string) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, "lais", "webhooks"), { recursive: true });
  mkdirSync(path.join(dir, "audit"), { recursive: true });
  writeFileSync(path.join(dir, "lais", "transactions.json"), JSON.stringify([{ Transaction_ID: "T-1" }]));
  writeFileSync(path.join(dir, "lais", "transactions.json.123.tmp"), "{half");
  writeFileSync(path.join(dir, "lais", "webhooks", "subdivision-outbox.json"), JSON.stringify({ version: 1, events: [] }));
  writeFileSync(path.join(dir, "lais", "webhooks", "worker.lock"), "{}");
  writeFileSync(path.join(dir, "audit", "audit-2026-12.jsonl"), '{"id":"a1"}\n');
}

const sources = (dir: string) => [
  { name: "lais", dir: path.join(dir, "lais") },
  { name: "audit", dir: path.join(dir, "audit") },
  { name: "bookmarks", dir: path.join(dir, "bookmarks") },
];
const snapshots = (dest: string) => (existsSync(dest) ? readdirSync(dest).filter((n) => n.startsWith("backup-")).sort() : []);

before(async () => {
  backup = await import("../src/common/backup/backup.js");
  status = await import("../src/modules/system/status.js");
});
after(() => rmSync(root, { recursive: true, force: true }));

describe("backup", () => {
  test("copies the data folders whole, leaves out temp and lock files, and records checksums; the data is not touched", async () => {
    const data = path.join(root, "b1-data");
    const dest = path.join(root, "b1-backups");
    seed(data);
    const before = readdirSync(path.join(data, "lais"), { recursive: true }).sort();
    const r = await backup.runBackup({ sources: sources(data), dest, keep: 5, now: new Date("2026-12-08T09:30:00.123Z") });

    assert.equal(r.snapshot, "backup-20261208T093000123Z");
    assert.deepEqual(snapshots(dest), ["backup-20261208T093000123Z"], "no .partial folder left");
    assert.deepEqual(r.missing, ["bookmarks"]);
    assert.deepEqual(r.skipped.sort(), ["lais/transactions.json.123.tmp", "lais/webhooks/worker.lock"]);
    const snap = path.join(dest, r.snapshot);
    assert.equal(readFileSync(path.join(snap, "lais", "transactions.json"), "utf8"), readFileSync(path.join(data, "lais", "transactions.json"), "utf8"));
    assert.ok(existsSync(path.join(snap, "audit", "audit-2026-12.jsonl")));
    assert.ok(!existsSync(path.join(snap, "lais", "webhooks", "worker.lock")));

    const manifest = JSON.parse(readFileSync(path.join(snap, "manifest.json"), "utf8"));
    assert.equal(manifest.files.length, r.files);
    for (const f of manifest.files as Array<{ path: string; sha256: string }>) {
      const sha = createHash("sha256").update(readFileSync(path.join(snap, ...f.path.split("/")))).digest("hex");
      assert.equal(sha, f.sha256, f.path);
    }
    assert.deepEqual(readdirSync(path.join(data, "lais"), { recursive: true }).sort(), before, "data folder unchanged");
  });

  test("a corrupt JSON store stops the backup: no snapshot, no leftovers", async () => {
    const data = path.join(root, "b2-data");
    const dest = path.join(root, "b2-backups");
    seed(data);
    writeFileSync(path.join(data, "lais", "transactions.json"), "{not json");
    await assert.rejects(backup.runBackup({ sources: sources(data), dest, keep: 5 }), /lais\/transactions\.json is not valid JSON/);
    assert.deepEqual(snapshots(dest), []);
  });

  test("refuses a backup folder inside a data folder, or one that contains it", async () => {
    const data = path.join(root, "b3-data");
    seed(data);
    await assert.rejects(backup.runBackup({ sources: sources(data), dest: path.join(data, "lais", "backups"), keep: 5 }), /must not be inside/);
    await assert.rejects(backup.runBackup({ sources: sources(data), dest: root, keep: 5 }), /must not be inside/);
  });

  test("keeps the newest BACKUP_KEEP snapshots and removes only its own folders", async () => {
    const data = path.join(root, "b4-data");
    const dest = path.join(root, "b4-backups");
    seed(data);
    mkdirSync(path.join(dest, "my-notes"), { recursive: true });
    const stale = path.join(dest, "backup-20200101T000000000Z.partial");
    const running = path.join(dest, "backup-20261208T000000000Z.partial");
    mkdirSync(stale);
    mkdirSync(running);
    utimesSync(stale, new Date("2020-01-01"), new Date("2020-01-01"));
    utimesSync(running, new Date("2026-12-04T01:00:00Z"), new Date("2026-12-04T01:00:00Z"));
    for (const day of ["01", "02", "03", "04"]) {
      await backup.runBackup({ sources: sources(data), dest, keep: 2, now: new Date(`2026-12-${day}T02:00:00Z`) });
    }
    assert.deepEqual(snapshots(dest), ["backup-20261203T020000000Z", "backup-20261204T020000000Z", "backup-20261208T000000000Z.partial"]);
    assert.ok(existsSync(path.join(dest, "my-notes")), "unrelated folder kept");
    assert.ok(!existsSync(stale), "a day-old .partial from a crashed run is cleared");
    assert.ok(existsSync(running), "a recent .partial (a run still going) is left alone");
  });

  test("a failed run is recorded but keeps the time of the last good backup", async () => {
    const dest = path.join(root, "b5-backups");
    await backup.recordBackupRun(dest, { ok: true, at: "2026-12-07T02:00:00.000Z", snapshot: "backup-20261207T020000Z" });
    const s = await backup.recordBackupRun(dest, { ok: false, at: "2026-12-08T02:00:00.000Z", error: "disk full" });
    assert.deepEqual(s, { lastRunAt: "2026-12-08T02:00:00.000Z", lastRunOk: false, lastError: "disk full", lastSuccessAt: "2026-12-07T02:00:00.000Z", lastSnapshot: "backup-20261207T020000Z" });
    assert.deepEqual(await backup.readBackupStatus(dest), s);
  });

  test("npm run backup-data: exit 0 and a recorded run; a failure exits 1 and is recorded; a misplaced BACKUP_DIR gets nothing written", () => {
    seed(dataDir);
    const statusFile = path.join(root, "backups", "last-backup.json");
    const run = (env: Record<string, string> = {}) =>
      spawnSync(process.execPath, ["--import", "@swc-node/register/esm-register", "src/scripts/backupData.ts"], {
        cwd: path.resolve(import.meta.dirname, ".."),
        env: { ...process.env, ...env },
        encoding: "utf8",
      });
    const ok = run();
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /Backup written: .*backup-\d{8}T\d{9}Z \(\d+ files/);
    const good = JSON.parse(readFileSync(statusFile, "utf8"));
    assert.equal(good.lastRunOk, true);

    writeFileSync(path.join(dataDir, "lais", "transactions.json"), "{not json");
    const broken = run();
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /Backup failed: .*not valid JSON/);
    const failed = JSON.parse(readFileSync(statusFile, "utf8"));
    assert.deepEqual([failed.lastRunOk, failed.lastSuccessAt], [false, good.lastSuccessAt]);
    seed(dataDir);

    const inside = path.join(dataDir, "lais", "inside");
    const misplaced = run({ BACKUP_DIR: inside });
    assert.equal(misplaced.status, 1);
    assert.match(misplaced.stderr, /Backup failed: .*must not be inside/);
    assert.equal(existsSync(inside), false, "nothing written inside the data folder");
  });
});

describe("status checks", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

  test("overall: any critical → critical; else any warning → warning", () => {
    const c = (s: "ok" | "warning" | "critical") => ({ name: s, status: s, detail: "" });
    assert.equal(status.overall([c("ok"), c("ok")]), "ok");
    assert.equal(status.overall([c("ok"), c("warning")]), "warning");
    assert.equal(status.overall([c("warning"), c("critical")]), "critical");
  });

  test("ArcGIS unreachable is critical", () => {
    assert.equal(status.arcgisCheck({ reachable: false }).status, "critical");
    assert.match(status.arcgisCheck({ reachable: true, version: "12.1.0", latencyMs: 80 }).detail, /12\.1\.0, 80 ms/);
  });

  test("data folders: no access or < 200 MB free is critical, < 1 GB free is a warning", () => {
    const ok = { name: "lais", dir: "/d/lais", state: "ok" as const };
    assert.equal(status.dataFolderCheck([ok, { name: "audit", dir: "/d/audit", state: "no-access" }], 50 * 1024 ** 3).status, "critical");
    assert.equal(status.dataFolderCheck([ok], 100 * 1024 ** 2).status, "critical");
    assert.equal(status.dataFolderCheck([ok], 500 * 1024 ** 2).status, "warning");
    const fine = status.dataFolderCheck([ok, { name: "bookmarks", dir: "/d/b", state: "absent" }], 50 * 1024 ** 3);
    assert.equal(fine.status, "ok");
    assert.match(fine.detail, /not created yet: bookmarks/);
  });

  test("LAIS notifications: failed, refused or retrying for over an hour need attention; a fresh retry does not", () => {
    const entry = (id: string, s: string, first: string) => ({ Transaction_ID: id, editingDone: { status: s, firstAttemptAt: first, requestedAt: first } }) as unknown as LedgerEntry;
    const fresh = [entry("T-OK", "delivered", hoursAgo(5)), entry("T-NEW", "retrying", hoursAgo(0.2))];
    assert.equal(status.editsDoneCheck(fresh, true, now).status, "ok");
    const check = status.editsDoneCheck([...fresh, entry("T-F", "failed", hoursAgo(30)), entry("T-R", "refused", hoursAgo(1)), entry("T-S", "retrying", hoursAgo(3))], true, now);
    assert.equal(check.status, "warning");
    assert.match(check.detail, /stopped retrying: T-F; refused by LAIS: T-R; still retrying after an hour: T-S/);
  });

  test("subdivision webhook: off is fine; dead-lettered or late events are a warning", () => {
    const ev = (key: string, s: string, created: string) => ({ key, status: s, createdAt: created }) as unknown as OutboxEvent;
    assert.equal(status.webhookCheck(false, null, now).status, "ok");
    assert.equal(status.webhookCheck(true, { events: [ev("A", "pending", hoursAgo(0.1)), ev("B", "delivered", hoursAgo(9))] }, now).status, "ok");
    const late = status.webhookCheck(true, { events: [ev("A", "dead", hoursAgo(9)), ev("B", "pending", hoursAgo(2))] }, now);
    assert.equal(late.status, "warning");
    assert.match(late.detail, /1 event\(s\) dead-lettered \(A\).*1 event\(s\) undelivered after an hour/);
  });

  test("backups: none, failed or older than 26 h is a warning (never critical)", () => {
    const run = (ok: boolean, last: number, good: number | null) => ({
      lastRunAt: hoursAgo(last),
      lastRunOk: ok,
      lastError: ok ? null : "disk full",
      lastSuccessAt: good === null ? null : hoursAgo(good),
      lastSnapshot: good === null ? null : "backup-x",
    });
    assert.equal(status.backupCheck(null, now).status, "warning");
    assert.match(status.backupCheck(run(false, 2, 26), now).detail, /failed: disk full; last good one 26 h ago/);
    assert.equal(status.backupCheck(run(true, 30, 30), now).status, "warning");
    assert.equal(status.backupCheck(run(true, 3, 3), now).status, "ok");
    const misplaced = status.backupCheck(run(true, 3, 3), now, "BACKUP_DIR (x) must not be inside the data folder y, nor contain it.");
    assert.equal(misplaced.status, "warning");
    assert.match(misplaced.detail, /Backups cannot run: BACKUP_DIR/);
  });
});

describe("GET /api/system/status", () => {
  let server: Server;
  let app: Awaited<ReturnType<typeof import("../src/app.factory.js").createApp>>;
  let api = "";
  const realFetch = globalThis.fetch;

  before(async () => {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(`${SERVER}/rest/info`)) return new Response(JSON.stringify({ fullVersion: "12.1.0" }), { status: 200, headers: { "Content-Type": "application/json" } });
      return realFetch(input, init);
    }) as typeof fetch;
    seed(dataDir);
    rmSync(path.join(root, "backups"), { recursive: true, force: true });
    const { createApp } = await import("../src/app.factory.js");
    app = await createApp();
    server = app.getHttpServer().listen(0);
    await new Promise((r) => server.once("listening", r));
    api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  after(() => {
    globalThis.fetch = realFetch;
    void app?.close();
  });

  test("needs credentials", async () => {
    assert.equal((await realFetch(`${api}/system/status`)).status, 401);
  });

  test("with the API key: every check, warning (no backup yet) answers 200; /health is unchanged", async () => {
    const res = await realFetch(`${api}/system/status`, { headers: { "x-api-key": KEY } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: string; checks: Array<{ name: string; status: string }> };
    assert.deepEqual(
      body.checks.map((c) => c.name),
      ["arcgis", "data_folders", "lais_ledger", "lais_edits_done", "subdivision_webhook", "backup"],
    );
    assert.equal(body.checks.find((c) => c.name === "arcgis")!.status, "ok");
    assert.equal(body.checks.find((c) => c.name === "backup")!.status, "warning");
    assert.equal(body.status, "warning");

    const health = (await (await realFetch(`${api}/health`)).json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(health).sort(), ["arcgis", "status", "time"]);
    assert.equal(health.status, "ok");
  });
});
