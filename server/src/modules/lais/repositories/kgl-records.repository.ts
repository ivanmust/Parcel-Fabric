import { config } from "../../../config/env.js";
import { arcgisPost, type ArcGisJson } from "../../../common/arcgis/arcgis-client.js";
import { sql } from "../../../common/utils/sql.js";
import { LaisConfigurationError } from "../domain/gis-errors.js";
import type { LedgerEntry } from "../models/ledger-entry.model.js";
import { VALIDATED } from "../domain/transaction-records.js";

const FIELDS = {
  transactionId: "transaction_id",
  transactionType: "transaction_type",
  transactionStatus: "transaction_status",
  transactionDate: "transaction_date",
  case: "case_",
  validationMessage: "validation_message",
  versionStatus: "version_status",
  versionName: "version_name",
} as const;

interface FeatureResult {
  success?: boolean;
  objectId?: number;
  globalId?: string;
  error?: { description?: string };
}

export class KglRecordConflictError extends Error {}
export class KglRecordValueError extends Error {}

interface ResolvedFields {
  transaction: Partial<Record<keyof typeof FIELDS, string>>;
  objectId: string;
  globalId: string;
  name: string;
  recordedDate?: string;
}

function resolvedFields(meta: ArcGisJson, transactionStatus?: string): ResolvedFields {
  const actual = new Map<string, string>(
    ((meta.fields ?? []) as Array<{ name?: string }>).flatMap((field) => (field.name ? [[field.name.toLowerCase(), field.name] as const] : [])),
  );
  const required = (Object.keys(FIELDS) as Array<keyof typeof FIELDS>).filter((key) => key !== "transactionStatus" || transactionStatus !== undefined);
  const transaction: Partial<Record<keyof typeof FIELDS, string>> = {};
  const missing: string[] = [];
  for (const key of required) {
    const field = actual.get(FIELDS[key]);
    if (!field) missing.push(FIELDS[key]);
    else transaction[key] = field;
  }
  if (missing.length) throw new LaisConfigurationError(`The KGL records table is missing fields: ${missing.join(", ")}`);
  if (meta.isDataBranchVersioned !== true) throw new LaisConfigurationError("The KGL records table is not branch versioned.");
  const globalId = typeof meta.globalIdField === "string" ? meta.globalIdField : actual.get("globalid");
  const name = actual.get("name");
  if (!globalId || !name) throw new LaisConfigurationError("The KGL records table must have the Parcel Fabric globalid and name fields.");
  return {
    transaction,
    objectId: String(meta.objectIdField ?? "OBJECTID"),
    globalId,
    name,
    recordedDate: actual.get("recordeddate"),
  };
}

function attributesFor(entry: LedgerEntry, fields: ResolvedFields) {
  const transaction = fields.transaction;
  const attributes: Record<string, unknown> = {
    [transaction.transactionId!]: entry.Transaction_ID,
    [transaction.transactionType!]: entry.Transaction_Type,
    [transaction.transactionDate!]: Date.parse(entry.Transaction_Date),
    [transaction.case!]: "Yes",
    [transaction.validationMessage!]: VALIDATED,
    [transaction.versionStatus!]: "VersionCreated",
    [transaction.versionName!]: entry.versionName,
  };
  if (entry.Transaction_Status !== undefined && transaction.transactionStatus) {
    attributes[transaction.transactionStatus] = entry.Transaction_Status;
  }
  if (fields.name) attributes[fields.name] = entry.versionName!.slice(entry.versionName!.lastIndexOf(".") + 1);
  if (fields.recordedDate) attributes[fields.recordedDate] = Date.parse(entry.Transaction_Date);
  return attributes;
}

interface KglRow {
  objectId?: number;
  globalId?: string;
  name?: string;
}

async function findKglRow(token: string, entry: LedgerEntry, tableUrl: string, fields: ResolvedFields, sessionId: string): Promise<KglRow | null> {
  const versionNameField = fields.transaction.versionName!;
  const outFields = [fields.objectId, versionNameField, fields.globalId, fields.name].filter((field): field is string => !!field);
  const matches = await arcgisPost(
    `${tableUrl}/query`,
    {
      where: `${versionNameField} = ${sql(entry.versionName!)}`,
      outFields: outFields.join(","),
      returnGeometry: "false",
      resultRecordCount: "2",
      gdbVersion: entry.versionName!,
      sessionID: sessionId,
    },
    token,
  );
  const existing = (matches.features ?? []) as Array<{ attributes?: Record<string, unknown> }>;
  if (existing.length > 1) throw new KglRecordConflictError(`Multiple KGL records already exist for version ${entry.versionName}.`);
  if (!existing.length) return null;
  const attributes = existing[0]?.attributes ?? {};
  return {
    ...(typeof attributes[fields.objectId] === "number" ? { objectId: attributes[fields.objectId] as number } : {}),
    ...(fields.globalId && typeof attributes[fields.globalId] === "string" ? { globalId: attributes[fields.globalId] as string } : {}),
    ...(fields.name && typeof attributes[fields.name] === "string" ? { name: attributes[fields.name] as string } : {}),
  };
}

export async function createKglRecord(token: string, entry: LedgerEntry, sessionId: string): Promise<{ created: boolean } & KglRow> {
  const tableUrl = config.lais.kglRecordsTableUrl;
  const meta = await arcgisPost(tableUrl, {}, token);
  const transactionIdField = ((meta.fields ?? []) as Array<{ name?: string; length?: number }>).find((field) => field.name?.toLowerCase() === FIELDS.transactionId);
  if (transactionIdField?.length && entry.Transaction_ID.length > transactionIdField.length) {
    throw new KglRecordValueError(`Transaction_ID is ${entry.Transaction_ID.length} characters; the KGL table field holds ${transactionIdField.length}.`);
  }
  const fields = resolvedFields(meta, entry.Transaction_Status);
  const existing = await findKglRow(token, entry, tableUrl, fields, sessionId);
  if (existing) return { created: false, ...existing };

  const result = await arcgisPost(
    `${tableUrl}/applyEdits`,
    {
      adds: JSON.stringify([{ attributes: attributesFor(entry, fields) }]),
      rollbackOnFailure: "true",
      gdbVersion: entry.versionName!,
      sessionID: sessionId,
    },
    token,
  );
  const adds = (result.addResults ?? []) as FeatureResult[];
  const added = adds[0];
  if (adds.length !== 1 || !added?.success) {
    throw new Error(added?.error?.description ?? "ArcGIS did not confirm the KGL record insert.");
  }
  if (typeof added.objectId === "number" && typeof added.globalId === "string") {
    return {
      created: true,
      objectId: added.objectId,
      globalId: added.globalId,
      name: entry.versionName!.slice(entry.versionName!.lastIndexOf(".") + 1),
    };
  }
  const inserted = await findKglRow(token, entry, tableUrl, fields, sessionId);
  if (!inserted) throw new Error("ArcGIS confirmed the insert but the KGL record could not be read back.");
  return { created: true, ...inserted };
}
