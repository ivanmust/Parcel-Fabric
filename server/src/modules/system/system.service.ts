import { Injectable } from "@nestjs/common";
import { access, constants, statfs } from "node:fs/promises";
import path from "node:path";
import { config } from "../../config/env.js";
import { logger } from "../../common/logging/logger.js";
import { backupLocationProblem, backupSources, readBackupStatus } from "../../common/backup/backup.js";
import { allEntries } from "../lais/repositories/ledger.repository.js";
import { subdivisionOutbox, subdivisionWebhookEnabled } from "../webhooks/domain/worker.js";
import {
  arcgisCheck,
  backupCheck,
  dataFolderCheck,
  editsDoneCheck,
  ledgerCheck,
  overall,
  webhookCheck,
  type ArcGisHealth,
  type FolderState,
  type StatusReport,
} from "./status.js";

const HEALTH_TTL_MS = 15_000;

const message = (error: unknown) => (error as Error).message;

async function folderState(name: string, dir: string): Promise<FolderState> {
  const full = path.resolve(dir);
  try {
    // Checked without writing anything: the status check must never change the data folders.
    await access(full, constants.R_OK | constants.W_OK);
    return { name, dir: full, state: "ok" };
  } catch (error) {
    return { name, dir: full, state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "no-access" };
  }
}

/** Free space on the disk holding the LAIS data (or the server folder before it exists). */
async function freeBytes(): Promise<number | null> {
  for (const dir of [path.resolve(config.LAIS_DATA_DIR), process.cwd()]) {
    try {
      const s = await statfs(dir);
      return s.bavail * s.bsize;
    } catch {
      // try the next one
    }
  }
  return null;
}

@Injectable()
export class SystemService {
  private lastCheck: { at: number; arcgis: ArcGisHealth } | null = null;

  /** Cached briefly so this public endpoint can't make the server hammer ArcGIS. */
  async health() {
    return { status: "ok", time: new Date().toISOString(), arcgis: await this.arcgis() };
  }

  /** Everything an operator should be told about; read-only, ArcGIS answer shared with /health. */
  async status(): Promise<StatusReport> {
    const now = Date.now();
    const webhookOn = subdivisionWebhookEnabled();
    const [arcgis, folders, free, ledger, outbox, backup] = await Promise.all([
      this.arcgis(),
      Promise.all([folderState("lais", config.LAIS_DATA_DIR), folderState("audit", config.AUDIT_DIR), folderState("bookmarks", config.BOOKMARKS_DIR)]),
      freeBytes(),
      allEntries().then(
        (entries) => ({ entries }),
        (error: unknown) => ({ error: message(error) }),
      ),
      webhookOn
        ? subdivisionOutbox()
            .events()
            .then(
              (events) => ({ events }),
              (error: unknown) => ({ error: message(error) }),
            )
        : Promise.resolve(null),
      readBackupStatus(config.BACKUP_DIR).catch((error: unknown) => ({ error: message(error) })),
    ]);
    const checks = [
      arcgisCheck(arcgis),
      dataFolderCheck(folders, free),
      ledgerCheck(ledger),
      editsDoneCheck("entries" in ledger ? ledger.entries : [], config.LAIS_EDITING_DONE === "true", now),
      webhookCheck(webhookOn, outbox, now),
      backupCheck(backup, now, backupLocationProblem(backupSources(config), config.BACKUP_DIR)),
    ];
    return { status: overall(checks), time: new Date(now).toISOString(), checks };
  }

  private async arcgis(): Promise<ArcGisHealth> {
    if (!this.lastCheck || Date.now() - this.lastCheck.at > HEALTH_TTL_MS) {
      this.lastCheck = { at: Date.now(), arcgis: await this.checkArcGis() };
    }
    return this.lastCheck.arcgis;
  }

  private async checkArcGis(): Promise<ArcGisHealth> {
    const started = Date.now();
    try {
      const response = await fetch(`${config.ARCGIS_SERVER_URL}/rest/info?f=json`, { signal: AbortSignal.timeout(10_000) });
      const info = (await response.json()) as { fullVersion?: string; currentVersion?: number };
      return { reachable: response.ok, version: info.fullVersion ?? info.currentVersion, latencyMs: Date.now() - started };
    } catch (error) {
      logger.warn({ err: (error as Error).message }, "ArcGIS Enterprise health check failed");
      return { reachable: false };
    }
  }

  /** Public, non-secret settings for the web app. */
  clientConfig() {
    return {
      portalUrl: config.PORTAL_URL,
      serverUrl: config.ARCGIS_SERVER_URL,
      oauthAppId: config.ARCGIS_OAUTH_APP_ID || null,
      services: config.services,
      project: { name: "Kigali Parcel Fabric", dataset: "kigaliParcels" },
      features: { laisEditingDone: config.LAIS_EDITING_DONE === "true" },
    };
  }
}
