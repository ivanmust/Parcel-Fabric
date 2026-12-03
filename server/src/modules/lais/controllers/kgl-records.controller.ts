import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiSecurity, ApiTags } from "@nestjs/swagger";
import { z } from "zod";
import { CurrentUser, RequirePermissions } from "../../../common/auth/auth.decorators.js";
import { HttpError } from "../../../common/errors/http-error.js";
import type { SessionUser } from "../../../common/auth/portal-auth.js";
import { KglRecordsService } from "../services/kgl-records.service.js";

const StartEditingBody = z.object({
  version_name: z.string().trim().min(1).max(255),
  session_id: z.string().trim().min(1).max(100),
}).strict();

@ApiTags("KGL records")
@ApiBearerAuth()
@ApiSecurity("apiKey")
@RequirePermissions("features:edit")
@Controller("lais-records")
export class KglRecordsController {
  constructor(private readonly records: KglRecordsService) {}

  @Post("start-editing")
  @HttpCode(200)
  @ApiOperation({ summary: "Ensure the LAIS transaction has a row in kgl_records when editing starts" })
  @ApiResponse({ status: 200, description: "KGL record already existed or was created" })
  @ApiResponse({ status: 404, description: "No LAIS transaction is recorded for this version" })
  async startEditing(@Body() body: unknown, @CurrentUser() user: SessionUser) {
    if (user.isApiClient) throw new HttpError(403, "Sign in with a Portal account to create a KGL record.", "forbidden");
    const parsed = StartEditingBody.safeParse(body);
    if (!parsed.success) throw new HttpError(400, "A valid version_name is required.", "invalid_version_name", parsed.error.issues);
    return this.records.createForVersion(parsed.data.version_name, parsed.data.session_id);
  }
}
