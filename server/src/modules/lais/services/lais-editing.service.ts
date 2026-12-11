import { Injectable } from "@nestjs/common";
import { logger } from "../../../common/logging/logger.js";
import { writeAudit } from "../../../common/audit/audit-log.js";
import { withServiceToken } from "../../../common/arcgis/arcgis-client.js";
import { HttpError } from "../../../common/errors/http-error.js";
import type { SessionUser } from "../../../common/auth/portal-auth.js";
import type { RequestInfo } from "../../../common/http/request-info.js";
import { EditingDoneError } from "../models/editing-done.model.js";
import { LaisConfigurationError } from "../domain/gis-errors.js";
import { ChangesError, versionChanges } from "../domain/version-changes.js";
import { AdoptError, adoptVersion } from "../domain/adopt-version.js";
import { editingDoneEnabled, previewEditingDone, requestEditingDone, transactionsForEditors, webhookConfigured } from "../domain/editing-done.js";


/**
 * The editor named in the notification (LAIS requires edited_by).
 * Portal users: their username. API key: optional body/query `edited_by` (ArcGIS Pro toolbox), else empty.
 */
function editorName(user: SessionUser, editedBy?: unknown): string {
  if (typeof editedBy === "string" && editedBy.trim()) return editedBy.trim().slice(0, 120);
  if (!user.isApiClient && user.username) return user.username;
  return "";
}

function requireEnabled(): void {
  if (!editingDoneEnabled()) throw new HttpError(503, "Editing done is switched off on this server (LAIS_EDITING_DONE).", "feature_disabled");
}

function requireTransactionId(transactionId: string): string {
  const id = transactionId.trim();
  if (!id) throw new HttpError(400, "A Transaction_ID is required", "invalid_transaction_id");
  return id;
}

/** Answers the editor can act on; GIS internals stay in the server log. */
function editingFailure(error: unknown, transactionId: string, operation: string): HttpError {
  if (error instanceof EditingDoneError) return new HttpError(error.status, error.message, error.code, error.details);
  if (error instanceof HttpError) return error;
  if (error instanceof LaisConfigurationError) {
    logger.error({ err: error.message, transactionId }, `LAIS editing done (${operation}): GIS service is not configured as expected`);
    return new HttpError(503, "The GIS integration is not available. Contact the GIS integration administrator.", "gis_not_configured");
  }
  logger.error({ err: error, transactionId }, `LAIS editing done (${operation}): GIS operation failed`);
  return new HttpError(502, "GIS could not be read right now. Try again in a moment.", "gis_unavailable");
}

@Injectable()
export class LaisEditingService {
  async list() {
    return { enabled: editingDoneEnabled(), configured: webhookConfigured(), transactions: await transactionsForEditors() };
  }

  /**
   * A LAIS version this server did not record (LAIS submitted to another copy of the API): rebuild its record from the
   * version's name and description so the editor can send Editing done. Nothing is changed in GIS.
   */
  async adopt(body: unknown, user: SessionUser, info: RequestInfo) {
    requireEnabled();
    const input = (body ?? {}) as { version_name?: unknown; UPIs?: unknown };
    if (typeof input.version_name !== "string" || !input.version_name.trim() || input.version_name.length > 120) throw new HttpError(400, "version_name is required (the LAIS version, e.g. SUBV-TRN14885875-20261201)", "invalid_version_name");
    const upis = input.UPIs;
    if (upis !== undefined && (!Array.isArray(upis) || upis.length > 50 || upis.some((u) => typeof u !== "string" || u.length > 40))) throw new HttpError(400, "UPIs must be a list of UPIs", "invalid_upis");
    const versionName = input.version_name.trim();
    const audit = (outcome: "success" | "failure", target: string, details: Record<string, unknown>) =>
      void writeAudit({ username: user.username, appRole: user.appRole, action: "lais.transaction.adopt", target, outcome, details, ip: info.ip, requestId: info.requestId }).catch(() => undefined);
    try {
      const { entry, adopted } = await withServiceToken((token) => adoptVersion(token, versionName, user.username, upis as string[] | undefined));
      audit("success", entry.Transaction_ID, { version: entry.versionName, UPIs: entry.UPIs, adopted });
      return {
        adopted,
        transaction: { Transaction_ID: entry.Transaction_ID, Transaction_Type: entry.Transaction_Type, UPIs: entry.UPIs, version_name: entry.versionName },
      };
    } catch (error) {
      if (error instanceof AdoptError) {
        audit("failure", versionName, { code: error.code, message: error.message });
        throw new HttpError(error.status, error.message, error.code.toLowerCase());
      }
      audit("failure", versionName, { code: "GIS_ERROR" });
      throw editingFailure(error, versionName, "adopt");
    }
  }

  async changes(transactionId: string, withGeometry: boolean) {
    const id = requireTransactionId(transactionId);
    try {
      return await withServiceToken((token) => versionChanges(token, id, { geometry: withGeometry }));
    } catch (error) {
      if (error instanceof ChangesError) throw new HttpError(error.status, error.message, error.code.toLowerCase());
      throw editingFailure(error, id, "changes");
    }
  }

  /** What would be sent to LAIS, with any problems to fix first. Sends nothing. */
  async preview(transactionId: string, user: SessionUser, editedBy?: unknown) {
    requireEnabled();
    const id = requireTransactionId(transactionId);
    try {
      return await previewEditingDone(id, editorName(user, editedBy));
    } catch (error) {
      throw editingFailure(error, id, "preview");
    }
  }

  /** The editor has finished: send the work under the record named after the version to LAIS. 200 delivered, else 202. */
  async editingDone(transactionId: string, user: SessionUser, info: RequestInfo, body?: unknown) {
    requireEnabled();
    const id = requireTransactionId(transactionId);
    const editedBy = editorName(user, (body as { edited_by?: unknown } | null)?.edited_by);
    if (!editedBy) {
      throw new HttpError(
        400,
        "edited_by is required (LAIS rejects an empty editor). Pass { \"edited_by\": \"portalUsername\" } when using the API key, or sign in as a Portal user.",
        "edited_by_required",
      );
    }
    const audit = (outcome: "success" | "failure", details: Record<string, unknown>) =>
      void writeAudit({
        username: editedBy,
        appRole: user.appRole,
        action: "lais.editing-done",
        target: id,
        outcome,
        details: { ...details, via: user.isApiClient ? "api-key" : "portal" },
        ip: info.ip,
        requestId: info.requestId,
      }).catch(() => undefined);

    try {
      const result = await withServiceToken((token) => requestEditingDone(token, id, editedBy));
      const { view } = result;
      audit(view.status === "refused" || view.status === "failed" ? "failure" : "success", {
        record: view.record_name,
        parcels: view.parcels,
        status: view.status,
        event_id: view.event_id,
        ...(view.last_result ? { result: view.last_result } : {}),
      });
      return { status: view.status === "delivered" ? 200 : 202, body: { editing_done: view, warnings: result.warnings } };
    } catch (error) {
      const failure = editingFailure(error, id, "send");
      audit("failure", { code: failure.code, message: failure.message });
      throw failure;
    }
  }
}
