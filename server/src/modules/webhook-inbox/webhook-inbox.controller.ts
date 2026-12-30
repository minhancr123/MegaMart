import { Controller, Get, Post, Param, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "src/guards/jwt-auth.guard";
import { AdminGuard } from "src/guards/admin.guard";
import { WebhookInboxService } from "./webhook-inbox.service";
@Controller("webhook-inbox")
@UseGuards(JwtAuthGuard, AdminGuard)
export class WebhookInboxController {
  constructor(private readonly inbox: WebhookInboxService) {}
  @Get("failures") failures() {
    return this.inbox.listFailures();
  }
  @Post(":id/retry") retry(@Param("id") id: string) {
    return this.inbox.retry(id);
  }
}
