import { logger } from "../../../common/logging/logger.js";
import { withLock } from "../../../common/utils/lock.js";
import { allEntries, getEntry, putEntry } from "../repositories/ledger.repository.js";
import { layerSchema } from "../repositories/plot-layer.repository.js";
import { findVersion, ownedVersions, versionDescription } from "../repositories/version.repository.js";
import type { LedgerEntry } from "../models/ledger-entry.model.js";
import { resolveParcels } from "./parcel-rules.js";
import { NEW_SUBMISSIONS } from "./submit-transaction.js";
import { UPI_PATTERN } from "./submission-validator.js";
import { shortVersionName, TYPE_CODES, versionNameFor } from "./version-naming.js";

/**
 * A LAIS version this server has no record of: LAIS submitted the transaction to another copy of the API (or this
 * server's ledger was lost), so the version exists in GIS but editors cannot send "Editing done" for it here.
 * The record is rebuilt from what the submission wrote on the version itself: its name
 * ({TYPE}-{CASE_NUMBER}-{DATE}) and its description ("LAIS {Type} UPI {first UPI}[ +n] {Transaction_ID}").
 */

export class AdoptError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AdoptError";
  }
}

const TYPE_BY_CODE = new Map(Object.entries(TYPE_CODES).map(([type, code]) => [code, type]));
const NAME = /^([A-Z]{4})-.+-(\d{4})(\d{2})(\d{2})$/;
const DESCRIPTION = /^LAIS (\S+) (?:UPI (\S+)(?: \+(\d+))?|new plot) (.+)$/;

export interface ReadVersion {
  type: string;
  transactionId: string;
  /** YYYY-MM-DD, from the version's name. */
  day: string;
  firstUpi: string | null;
  /** UPIs after the first one (the description only names the first). */
  more: number;
}

/** What the version's name and description say about its transaction, or why they cannot be trusted. */
export function readLaisVersion(shortName: string, description: string): ReadVersion {
  const name = NAME.exec(shortName);
  const text = DESCRIPTION.exec(description.trim());
  if (!name || !text) throw new AdoptError(422, "NOT_A_LAIS_VERSION", `${shortName} is not a version made by a LAIS submission: its name or description does not have the LAIS format.`);
  const type = TYPE_BY_CODE.get(name[1]!);
  const day = `${name[2]}-${name[3]}-${name[4]}`;
  const transactionId = text[4]!.trim();
  if (!type || type !== text[1]) throw new AdoptError(422, "NOT_A_LAIS_VERSION", `The name and description of ${shortName} name different transaction types.`);
  if (versionNameFor({ Transaction_ID: transactionId, Transaction_Type: type, Transaction_Date: day }) !== shortName) {
    throw new AdoptError(422, "TRANSACTION_ID_UNREADABLE", `The Transaction_ID read from the description of ${shortName} (${transactionId}) does not give this version's name; the description may be cut short. Ask LAIS to resubmit.`);
  }
  return { type, transactionId, day, firstUpi: text[2] ?? null, more: text[3] ? Number(text[3]) : 0 };
}

function upisOf(read: ReadVersion, given: string[] | undefined): string[] {
  if (!read.firstUpi) return [];
  const needed = read.more + 1;
  if (read.more === 0 && !given?.length) return [read.firstUpi];
  if (!given || given.length !== needed || new Set(given).size !== needed || !given.includes(read.firstUpi) || !given.every((u) => UPI_PATTERN.test(u))) {
    throw new AdoptError(422, "UPIS_REQUIRED", `This transaction covers ${needed} parcel(s) but its version only names the first (${read.firstUpi}). Give all ${needed} UPIs, including that one.`);
  }
  return given;
}

/** Record the version's transaction in this server's ledger. Idempotent: an already recorded transaction is answered as it is. */
export async function adoptVersion(token: string, versionName: string, by: string, givenUpis?: string[]): Promise<{ entry: LedgerEntry; adopted: boolean }> {
  const version = await findVersion(token, shortVersionName(versionName));
  if (!version) throw new AdoptError(404, "VERSION_NOT_FOUND", `GIS has no LAIS version named ${shortVersionName(versionName)}.`);
  const read = readLaisVersion(shortVersionName(version.name), await versionDescription(token, version));

  return withLock(read.transactionId.toLowerCase(), () =>
    withLock(NEW_SUBMISSIONS, async () => {
      const known = await getEntry(read.transactionId);
      if (known) {
        if (known.versionName?.toLowerCase() === version.name.toLowerCase()) return { entry: known, adopted: false };
        throw new AdoptError(409, "ALREADY_RECORDED", `${read.transactionId} is already recorded here with another version (${known.versionName ?? "none yet"}).`);
      }
      const used = (await allEntries()).find((e) => e.versionName?.toLowerCase() === version.name.toLowerCase());
      if (used) throw new AdoptError(409, "ALREADY_RECORDED", `This version already belongs to ${used.Transaction_ID} on this server.`);

      const UPIs = upisOf(read, givenUpis);
      const schema = await layerSchema(token);
      const parcels = await resolveParcels(token, schema, UPIs, (i) => `UPIs[${i}]`);
      if (parcels.errors.length) throw new AdoptError(422, "PARCEL_NOT_AVAILABLE", parcels.errors.map((e) => e.message).join(" "));

      const open = (await allEntries()).filter((e) => e.versionName && !e.completion && e.objectIds.some((id) => parcels.objectIds.includes(id)));
      if (open.length) {
        const versions = await ownedVersions(token);
        const other = open.find((e) => versions.has(shortVersionName(e.versionName!).toLowerCase()));
        if (other) throw new AdoptError(409, "UPI_IN_TRANSACTION", `A parcel of this transaction is already in ${other.Transaction_ID}, which GIS has not finished.`);
      }

      const at = new Date().toISOString();
      const entry = await putEntry({
        UPIs,
        Transaction_ID: read.transactionId,
        Transaction_Type: read.type,
        // Only the day is known (it is in the version's name); the time and offset LAIS sent are not kept by GIS.
        Transaction_Date: `${read.day}T00:00:00+02:00`,
        objectIds: parcels.objectIds,
        versionName: version.name,
        attributesWritten: false,
        adopted: { by, at },
      });
      logger.info({ transactionId: read.transactionId, version: version.name, UPIs, by }, "LAIS transaction rebuilt from its GIS version");
      return { entry, adopted: true };
    }),
  );
}
