import { Module } from "@nestjs/common";
import { LaisTransactionsController } from "./controllers/lais-transactions.controller.js";
import { LaisEditingController } from "./controllers/lais-editing.controller.js";
import { LaisRecordsController } from "./controllers/lais-records.controller.js";
import { LaisWorkflowController } from "./controllers/lais-workflow.controller.js";
import { KglRecordsController } from "./controllers/kgl-records.controller.js";
import { LaisTransactionsService } from "./services/lais-transactions.service.js";
import { LaisEditingService } from "./services/lais-editing.service.js";
<<<<<<< HEAD
import { KglRecordsService } from "./services/kgl-records.service.js";

@Module({
  controllers: [LaisTransactionsController, LaisEditingController, LaisWorkflowController, KglRecordsController],
  providers: [LaisTransactionsService, LaisEditingService, KglRecordsService],
=======
import { LaisRecordsService } from "./services/lais-records.service.js";

@Module({
  controllers: [LaisTransactionsController, LaisEditingController, LaisRecordsController, LaisWorkflowController],
  providers: [LaisTransactionsService, LaisEditingService, LaisRecordsService],
>>>>>>> 737836b146f8b489697b5618c8cc366c5760b72e
})
export class LaisModule {}
