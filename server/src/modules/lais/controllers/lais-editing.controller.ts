import { Body, Controller, Get, HttpCode, Param, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiOperation, ApiQuery, ApiResponse, ApiSecurity, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { CurrentUser, RequirePermissions } from "../../../common/auth/auth.decorators.js";
import type { SessionUser } from "../../../common/auth/portal-auth.js";
import { ReqInfo, type RequestInfo } from "../../../common/http/request-info.js";
import { NotificationPreviewDto } from "../dto/editing-done.dto.js";
import { LaisEditingService } from "../services/lais-editing.service.js";

/** "Editing done" for GIS editors: the web app's side of the GIS → LAIS notification. */
@ApiTags("LAIS editing")
@ApiBearerAuth()
@ApiSecurity("apiKey")
@RequirePermissions("features:edit")
@Controller("lais-editing/transactions")
export class LaisEditingController {
  constructor(private readonly editing: LaisEditingService) {}

  @Get()
  @ApiOperation({ summary: "LAIS transactions with a version, and where each notification stands" })
  list() {
    return this.editing.list();
  }

  @Post("adopt")
  @HttpCode(200)
  @ApiOperation({
    summary: "Record a LAIS version this server does not know, so Editing done can be sent for it",
    description:
      "For a LAIS version that exists in GIS but was submitted to another copy of the API. Rebuilds the transaction's record from the version's name and description " +
      "({TYPE}-{CASE_NUMBER}-{DATE}, \"LAIS {Type} UPI … {Transaction_ID}\"). Changes nothing in GIS. A Merge of several parcels needs `UPIs` (the description names only the first).",
  })
  @ApiBody({ schema: { type: "object", required: ["version_name"], properties: { version_name: { type: "string", example: "SUBV-TRN14885875-20261201" }, UPIs: { type: "array", items: { type: "string" } } } } })
  @ApiResponse({ status: 422, description: "not_a_lais_version, transaction_id_unreadable, upis_required, parcel_not_available" })
  @ApiResponse({ status: 409, description: "already_recorded, upi_in_transaction" })
  adopt(@Body() body: unknown, @CurrentUser() user: SessionUser, @ReqInfo() info: RequestInfo) {
    return this.editing.adopt(body, user, info);
  }

  @Get(":transactionId/changes")
  @ApiOperation({ summary: "What the version changed compared with sde.DEFAULT, for review before Editing done" })
  @ApiQuery({ name: "geometry", required: false, type: Boolean })
  changes(@Param("transactionId") transactionId: string, @Query("geometry") geometry?: string) {
    return this.editing.changes(transactionId, String(geometry ?? "false").toLowerCase() === "true");
  }

  @Get(":transactionId/preview")
  @ApiOperation({ summary: "The editing.completed notification for this transaction (sends nothing)" })
  @ApiOkResponse({ type: NotificationPreviewDto, description: "The notification as LAIS receives it; event_id and sent_at stay null until it is sent" })
  @ApiQuery({ name: "edited_by", required: false, description: "Editor name for API-key callers (LAIS requires edited_by). Portal callers use the signed-in user." })
  @ApiResponse({ status: 422, description: "not_ready: the work is not finished; error.details.problems says what to fix" })
  preview(@Param("transactionId") transactionId: string, @CurrentUser() user: SessionUser, @Query("edited_by") editedBy?: string) {
    return this.editing.preview(transactionId, user, editedBy);
  }

  @Post(":transactionId/editing-done")
  @ApiOperation({
    summary: "Send the finished work to LAIS for the registrar's approval",
    description:
      "The work must use the Parcel Fabric record named after the version. Sends editing.completed to LAIS_WEBHOOK_URL. " +
      "Portal callers are named as edited_by automatically. API-key callers (e.g. ArcGIS Pro) must send { \"edited_by\": \"portalUsername\" }. " +
      "200 when LAIS received it, 202 while it is being retried.",
  })
  @ApiBody({
    required: false,
    schema: { type: "object", properties: { edited_by: { type: "string", example: "publisher", description: "Required when authenticating with X-API-Key" } } },
  })
  async editingDone(
    @Param("transactionId") transactionId: string,
    @Body() body: unknown,
    @CurrentUser() user: SessionUser,
    @ReqInfo() info: RequestInfo,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.editing.editingDone(transactionId, user, info, body);
    response.status(result.status);
    return result.body;
  }
}
