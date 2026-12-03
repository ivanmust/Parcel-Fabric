import type { GeoJsonPolygon } from "../../../common/utils/geojson.js";
import type { ParcelSummary } from "./editing-done.model.js";


export type PreviewState = "awaiting_edit" | "proposed" | "posted" | "closed";

/**
 * `assigned`: the parcel has its UPI in GIS; `planned`: GIS has reserved it for the approval that is posting now;
 * `pending`: GIS gives the UPI when the registrar approves.
 */
export type UpiStatus = "assigned" | "planned" | "pending";

export interface PreviewParcel extends ParcelSummary {
  /** The Plot's global id: the approval answers each new parcel's UPI by it. Null when the layer has none. */
  parcel_ref: string | null;
  upi_status: UpiStatus;
  /** GeoJSON, EPSG:4326. */
  geometry: GeoJsonPolygon | null;
}

export interface ParcelPreview {
  Transaction_ID: string;
  Transaction_Type: string;
  /** What LAIS sees in GET /transactions/{id}. */
  stage: "InReview" | "Posted" | "Closed";
  state: PreviewState;
  version_name: string | null;
  /** The parcels as they were before the change (sde.DEFAULT). */
  parent_parcels: PreviewParcel[];
  /** The parcels after the change. */
  child_parcels: PreviewParcel[];
  totals: { parent_area_sqm: number; child_area_sqm: number; difference_sqm: number };
  /** [west, south, east, north] of every shape, EPSG:4326; null when nothing has a boundary. */
  bbox: [number, number, number, number] | null;
  warnings: string[];
  generated_at: string;
}
