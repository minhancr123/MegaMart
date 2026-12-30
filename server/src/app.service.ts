import { Injectable } from "@nestjs/common";
import { PrismaService } from "./prismaClient/prisma.service";

@Injectable()
export class AppService {
  constructor(private prisma: PrismaService) {}
  getHello() {
    return { status: "ok", service: "MegaMart" };
  }
  async readiness() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { status: "ready" };
  }
  async metrics() {
    const started = Date.now();
    let dbOk = true;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      dbOk = false;
    }
    const mem = process.memoryUsage();
    return {
      status: dbOk ? "ok" : "degraded",
      service: "MegaMart",
      version:
        process.env.IMAGE_TAG ||
        process.env.npm_package_version ||
        "dev",
      environment: process.env.NODE_ENV || "development",
      uptimeSeconds: Math.round(process.uptime()),
      db: { ok: dbOk, latencyMs: Date.now() - started },
      memory: {
        rssMb: Math.round(mem.rss / 1024 / 1024),
        heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
      },
      timestamp: new Date().toISOString(),
    };
  }
}
