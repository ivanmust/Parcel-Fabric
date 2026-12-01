import { Injectable } from "@nestjs/common";
import { logger } from "../../../common/logging/logger.js";
import { writeAudit } from "../../../common/audit/audit-log.js";
import { withServiceToken } from "../../../common/arcgis/arcgis-client.js";
import { HttpError } from "../../../common/errors/http-error.js";
import type { SessionUser } from "../../../common/auth/portal-auth.js";
import type { RequestInfo } from "../../../common/http/request-info.js";
import { LaisConfigurationError } from "../domain/gis-errors.js";
import { recordFor } from "../domain/submit-transaction.js";
import { shortVersionName } from "../domain/version-naming.js";
import { allEntries } from "../repositories/ledger.repository.js";
import { layerSchema } from "../repositories/plot-layer.repository.js";

export interface StartEditingRecord {
  /** False: the version is not a LAIS transaction's version, so the editor makes records by hand as before. */
  lais_transaction: boolean;
  transaction_id: string | null;
  /** Subdivision, Merge, CorrectBoundaries or CreatePlot: the only kind of edit the editor may make in this version. */
  transaction_type: string | null;
  /** The parcels the transaction was started for: the only existing parcels the editor may change in this version. */
  upis: string[];
  /** The Records row to have in the version: its name and the transaction fields, by the table's field names. */
  record: { name: string; attributes: Record<string, unknown> } | null;
}

const NOT_LAIS: StartEditingRecord = { lais_transaction: false, transaction_id: null, transaction_type: null, upis: [], record: null };

function versionNameOf(body: unknown): string {
  const raw = body && typeof body === "object" ? (body as Record<string, unknown>).version_name : undefined;
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name || name.length > 200) throw new HttpError(400, "version_name is required: the name of the version being edited.", "invalid_version_name");
  return name;
}

/**
 * The web app calls this when an editor starts editing a version. The editor's own edit session holds the
 * version, so the row is added by that session (with the editor's token); this answers with exactly what
 * to write, taken from the LAIS transaction the version belongs to. Nothing is written here.
 */
@Injectable()
export class LaisRecordsService {
  async startEditing(body: unknown, user: SessionUser, info: RequestInfo): Promise<StartEditingRecord> {
    const version = versionNameOf(body);
    const wanted = shortVersionName(version).toLowerCase();
    try {
      const entry = (await allEntries()).find((e) => e.versionName && shortVersionName(e.versionName).toLowerCase() === wanted);
      if (!entry) return NOT_LAIS;
      const schema = await withServiceToken((token) => layerSchema(token));
      const row = recordFor(schema, entry, { name: entry.versionName! });
      const transaction = { lais_transaction: true, transaction_id: entry.Transaction_ID, transaction_type: entry.Transaction_Type, upis: [...entry.UPIs] };
      if (!row) return { ...transaction, record: null };
      void writeAudit({
        username: user.username,
        appRole: user.appRole,
        action: "lais.record.start-editing",
        target: entry.Transaction_ID,
        outcome: "success",
        details: { version: entry.versionName },
        ip: info.ip,
        requestId: info.requestId,
      }).catch(() => undefined);
      return { ...transaction, record: { name: String(row.attributes[row.nameField]), attributes: row.attributes } };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error instanceof LaisConfigurationError) {
        logger.error({ err: error.message, version }, "LAIS records (start editing): GIS service is not configured as expected");
        throw new HttpError(503, "The GIS integration is not available. Contact the GIS integration administrator.", "gis_not_configured");
      }
      logger.error({ err: error, version }, "LAIS records (start editing): GIS could not be read");
      throw new HttpError(502, "GIS could not be read right now. Try again in a moment.", "gis_unavailable");
    }
  }
}
