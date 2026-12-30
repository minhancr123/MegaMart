import { Module, forwardRef } from "@nestjs/common";
import { PrismaModule } from "src/prismaClient/prisma.module";
import { LoyaltyService } from "./loyalty.service";
import { LoyaltyExpiryScheduler } from "./loyalty-expiry.scheduler";
import { LoyaltyController } from "./loyalty.controller";

@Module({
  imports: [PrismaModule],
  controllers: [LoyaltyController],
  providers: [LoyaltyService, LoyaltyExpiryScheduler],
  exports: [LoyaltyService],
})
export class LoyaltyModule {}
