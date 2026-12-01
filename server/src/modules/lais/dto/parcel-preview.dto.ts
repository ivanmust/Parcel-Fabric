import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class PreviewParcelDto {
  @ApiPropertyOptional({ nullable: true, example: "4/03/11/01/714", description: "The parcel's UPI; null until GIS assigns it (at approval)" })
  UPI!: string | null;

  @ApiProperty({ enum: ["assigned", "planned", "pending"], description: "assigned: GIS holds the UPI · planned: reserved by the approval that is posting · pending: GIS assigns it when the registrar approves" })
  upi_status!: string;

  @ApiPropertyOptional({ nullable: true, example: "{6F1D0C5E-0B7A-4C56-9D1E-2F7A3B9C1D44}", description: "The parcel's global id: approval answers each new parcel's UPI by it" })
  parcel_ref!: string | null;

  @ApiPropertyOptional({ nullable: true, example: 921.4 })
  area_sqm!: number | null;

  @ApiPropertyOptional({ nullable: true }) province!: string | null;
  @ApiPropertyOptional({ nullable: true }) district!: string | null;
  @ApiPropertyOptional({ nullable: true }) sector!: string | null;
  @ApiPropertyOptional({ nullable: true }) cell!: string | null;
  @ApiPropertyOptional({ nullable: true }) village!: string | null;

  @ApiPropertyOptional({ nullable: true, type: Object, description: "GeoJSON Polygon or MultiPolygon, EPSG:4326" })
  geometry!: unknown;
}

export class PreviewTotalsDto {
  @ApiProperty({ example: 1842.8 }) parent_area_sqm!: number;
  @ApiProperty({ example: 1842.8 }) child_area_sqm!: number;
  @ApiProperty({ example: 0 }) difference_sqm!: number;
}

export class ParcelPreviewDto {
  @ApiProperty({ example: "LAIS-SUB-2026-00125" }) Transaction_ID!: string;
  @ApiProperty({ example: "Subdivision" }) Transaction_Type!: string;

  @ApiProperty({ enum: ["InReview", "Posted", "Closed"] })
  stage!: string;

  @ApiProperty({ enum: ["awaiting_edit", "proposed", "posted", "closed"], description: "awaiting_edit: nothing saved yet (only the parent) · proposed: the editor's saved work · posted: official parcels · closed: removed without posting" })
  state!: string;

  @ApiPropertyOptional({ nullable: true }) version_name!: string | null;

  @ApiProperty({ type: [PreviewParcelDto], description: "Before: the parcels as they are in sde.DEFAULT" })
  parent_parcels!: PreviewParcelDto[];

  @ApiProperty({ type: [PreviewParcelDto], description: "After: the resulting parcels, with their UPIs" })
  child_parcels!: PreviewParcelDto[];

  @ApiProperty({ type: PreviewTotalsDto }) totals!: PreviewTotalsDto;

  @ApiPropertyOptional({ nullable: true, type: [Number], example: [30.0583, -1.9441, 30.0589, -1.9437], description: "[west, south, east, north], EPSG:4326" })
  bbox!: number[] | null;

  @ApiProperty({ type: [String], description: "Things LAIS should know, such as UPIs not assigned yet or an area that does not add up" })
  warnings!: string[];

  @ApiProperty({ example: "2026-12-01T10:00:00.000Z" }) generated_at!: string;

  @ApiProperty({ description: "The picture as an SVG document (before | after, same scale, UPIs and areas); show it inline or save it as .svg" })
  svg!: string;
}

export class ParcelPreviewResponseDto {
  @ApiProperty({ example: true }) success!: boolean;
  @ApiProperty({ example: "Yes" }) case!: string;
  @ApiProperty() message!: string;
  @ApiProperty({ type: ParcelPreviewDto }) data!: ParcelPreviewDto;
}
