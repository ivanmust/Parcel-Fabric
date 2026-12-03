import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

<<<<<<< HEAD
=======
export class ApproveTransactionDto {
  @ApiPropertyOptional({ format: "uuid", description: "The editing-done notification being approved. Optional: when omitted, the latest work GIS sent is approved." })
  event_id?: string;

  @ApiProperty({ maxLength: 100 })
  approved_by!: string;

  @ApiPropertyOptional({
    description: "Ignored when the parent parcels' UPIs give one cell: the new UPIs follow the parent UPI. Used only when the parents cannot decide (several cells, or no parent).",
    example: "1/02/13/02",
  })
  cell?: string;
}

>>>>>>> 737836b146f8b489697b5618c8cc366c5760b72e
export class RejectTransactionDto {
  @ApiPropertyOptional({ format: "uuid", description: "The editing-done notification being rejected. Omit to use the latest delivered notification." })
  event_id?: string;

  @ApiProperty({ maxLength: 100 })
  rejected_by!: string;

  @ApiProperty({ maxLength: 1000 })
  reason!: string;
}

export class AssignedUpiDto {
  @ApiProperty({ description: "The parcel's Plot global id from the notification" })
  parcel_ref!: string;

  @ApiProperty({ example: "1/02/13/02/3875" })
  UPI!: string;
}

export class ApprovalDto {
  @ApiProperty()
  event_id!: string;

  @ApiProperty({ enum: ["approving", "approved"] })
  status!: string;

  @ApiProperty()
  approved_by!: string;

  @ApiProperty({ type: String, nullable: true })
  approved_at!: string | null;

  @ApiProperty({ type: String, nullable: true })
  cell!: string | null;

  @ApiProperty({ type: [AssignedUpiDto] })
  upis!: AssignedUpiDto[];
}

export class RejectionDto {
  @ApiProperty()
  event_id!: string;

  @ApiProperty()
  rejected_by!: string;

  @ApiProperty()
  rejected_at!: string;

  @ApiProperty()
  reason!: string;
}
