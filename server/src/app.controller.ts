import { Controller, Get } from "@nestjs/common";
import { AppService } from "./app.service";

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get("health/ready")
  readiness() {
    return this.appService.readiness();
  }

  @Get("health/metrics")
  metrics() {
    return this.appService.metrics();
  }

  @Get()
  getHello() {
    return this.appService.getHello();
  }
}
