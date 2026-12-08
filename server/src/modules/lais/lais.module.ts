import { Module } from "@nestjs/common";
import { LaisTransactionsController } from "./controllers/lais-transactions.controller.js";
import { LaisEditingController } from "./controllers/lais-editing.controller.js";
import { LaisRecordsController } from "./controllers/lais-records.controller.js";
import { LaisWorkflowController } from "./controllers/lais-workflow.controller.js";
import { LaisTransactionsService } from "./services/lais-transactions.service.js";
import { LaisEditingService } from "./services/lais-editing.service.js";
import { LaisRecordsService } from "./services/lais-records.service.js";

@Module({
  controllers: [LaisTransactionsController, LaisEditingController, LaisRecordsController, LaisWorkflowController],
  providers: [LaisTransactionsService, LaisEditingService, LaisRecordsService],
})
export class LaisModule {}
