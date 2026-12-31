import { Module } from "@nestjs/common";
import { PrismaModule } from "src/prismaClient/prisma.module";
import { AdminNotificationsController } from "./admin-notifications.controller";

@Module({
  imports: [PrismaModule],
  controllers: [AdminNotificationsController],
})
export class AdminNotificationsModule {}
