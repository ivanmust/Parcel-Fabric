import { Controller, Get, Res } from "@nestjs/common";
import type { Response } from "express";
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiSecurity, ApiTags } from "@nestjs/swagger";
import { Public, RequirePermissions } from "../../common/auth/auth.decorators.js";
import { SystemService } from "./system.service.js";

@ApiTags("System")
@Public()
@Controller()
export class SystemController {
  constructor(private readonly system: SystemService) {}

  @Get("health")
  @ApiOperation({ summary: "Liveness and ArcGIS Enterprise reachability" })
  health() {
    return this.system.health();
  }

  @Get("system/status")
  @RequirePermissions("admin:audit")
  @ApiBearerAuth()
  @ApiSecurity("apiKey")
  @ApiOperation({
    summary: "Operational status for monitoring: ArcGIS, data folders and disk, LAIS ledger and notifications, subdivision webhook, backups",
    description:
      "Administrators or the API key. Read-only. `status` is ok, warning or critical; each check says what is wrong. " +
      "HTTP 503 only when critical (ArcGIS down, data folders unreadable or the disk nearly full, ledger unreadable); warnings answer 200, " +
      "so a monitor can page on 503 and send a daily e-mail on `\"status\":\"warning\"`.",
  })
  @ApiOkResponse({ description: "{ status, time, checks: [{ name, status, detail }] }" })
  @ApiResponse({ status: 503, description: "Same body, status critical" })
  async status(@Res({ passthrough: true }) res: Response) {
    const report = await this.system.status();
    if (report.status === "critical") res.status(503);
    return report;
  }

  @Get("config")
  @ApiOperation({ summary: "Public settings for the web app" })
  clientConfig() {
    return this.system.clientConfig();
  }
}
