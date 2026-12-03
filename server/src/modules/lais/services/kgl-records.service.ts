import { Injectable } from "@nestjs/common";
import { logger } from "../../../common/logging/logger.js";
import { withServiceToken } from "../../../common/arcgis/arcgis-client.js";
import { HttpError } from "../../../common/errors/http-error.js";
import { withLock } from "../../../common/utils/lock.js";
import { allEntries } from "../repositories/ledger.repository.js";
import { createKglRecord, KglRecordConflictError, KglRecordValueError } from "../repositories/kgl-records.repository.js";
import type { LedgerEntry } from "../models/ledger-entry.model.js";
import { LaisConfigurationError } from "../domain/gis-errors.js";

@Injectable()
export class KglRecordsService {
  async createForVersion(versionName: string, sessionId: string) {
    const matches = (await allEntries()).filter((entry) => entry.versionName?.toLowerCase() === versionName.toLowerCase());
    if (!matches.length) throw new HttpError(404, "No LAIS transaction is recorded for this version.", "transaction_not_found");
    if (matches.length > 1) throw new HttpError(409, "More than one LAIS transaction is recorded for this version.", "duplicate_version");

    const entry: LedgerEntry = matches[0]!;
    return withLock(`kgl-record:${versionName.toLowerCase()}`, async () => {
      try {
        const result = await withServiceToken((token) => createKglRecord(token, entry, sessionId));
        return {
          success: true,
          created: result.created,
          data: {
            Transaction_ID: entry.Transaction_ID,
            version_name: entry.versionName,
            ...(result.objectId === undefined ? {} : { object_id: result.objectId }),
            ...(result.globalId === undefined ? {} : { global_id: result.globalId }),
            ...(result.name === undefined ? {} : { name: result.name }),
          },
        };
      } catch (error) {
        if (error instanceof HttpError) throw error;
        if (error instanceof KglRecordConflictError) throw new HttpError(409, error.message, "duplicate_kgl_records");
        if (error instanceof KglRecordValueError) throw new HttpError(422, error.message, "kgl_record_value_too_long");
        if (error instanceof LaisConfigurationError) {
          logger.error({ err: error.message, versionName }, "KGL records table is not configured as expected");
          throw new HttpError(503, "The KGL records table is not configured correctly. Contact the GIS integration administrator.", "kgl_records_not_configured");
        }
        logger.error({ err: error, versionName }, "Could not create the KGL record");
        throw new HttpError(502, "The KGL record could not be created. Try again.", "kgl_records_unavailable");
      }
    });
  }
}
