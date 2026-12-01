import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser, RequirePermissions } from "../../../common/auth/auth.decorators.js";
import type { SessionUser } from "../../../common/auth/portal-auth.js";
import { ReqInfo, type RequestInfo } from "../../../common/http/request-info.js";
import { LaisRecordsService } from "../services/lais-records.service.js";

/** The Records row of a LAIS transaction, made when an editor starts editing its version. */
@ApiTags("LAIS records")
@ApiBearerAuth()
@RequirePermissions("features:edit")
@Controller("lais-records")
export class LaisRecordsController {
  constructor(private readonly records: LaisRecordsService) {}

  @Post("start-editing")
  @HttpCode(200)
  @ApiOperation({
    summary: "What Records row to have in a version the editor is starting to edit",
    description:
      "For a version created by a LAIS transaction: the record named after the version, with transaction_id, transaction_type, transaction_status (only if LAIS sent it), transaction_date, case_, validation_message, version_status and version_name. The web app adds that row in the editor's own edit session when it does not exist yet, so the editor never creates the record by hand. Also answers the transaction's own transaction_type and upis, which the web app uses to limit the version to that kind of edit on those parcels. Any other version answers lais_transaction: false. Writes nothing.",
  })
  @ApiBody({ schema: { type: "object", required: ["version_name"], properties: { version_name: { type: "string", example: "svc_lais.SUBV-LAIS-SUB-2026-00125-20261124" } } } })
  @ApiOkResponse({ description: "{ lais_transaction, transaction_id, transaction_type, upis, record: { name, attributes } | null }" })
  startEditing(@Body() body: unknown, @CurrentUser() user: SessionUser, @ReqInfo() info: RequestInfo) {
    return this.records.startEditing(body, user, info);
  }
}
