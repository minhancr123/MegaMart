import { Global, Module } from "@nestjs/common";
import { PrismaModule } from "src/prismaClient/prisma.module";
import { WebhookInboxService } from "./webhook-inbox.service";
import { WebhookInboxController } from "./webhook-inbox.controller";
@Global()
@Module({
  imports: [PrismaModule],
  providers: [WebhookInboxService],
  controllers: [WebhookInboxController],
  exports: [WebhookInboxService],
})
export class WebhookInboxModule {}
