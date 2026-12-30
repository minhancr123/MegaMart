import { Injectable } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { LoyaltyService } from "./loyalty.service";

@Injectable()
export class LoyaltyExpiryScheduler {
  constructor(private readonly loyaltyService: LoyaltyService) {}

  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async expirePoints() {
    await this.loyaltyService.expirePoints();
  }
}
