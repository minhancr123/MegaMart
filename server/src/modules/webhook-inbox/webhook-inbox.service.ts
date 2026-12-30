import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrismaService } from "src/prismaClient/prisma.service";

@Injectable()
export class WebhookInboxService {
  private readonly logger = new Logger(WebhookInboxService.name);
  private handlers = new Map<string, (payload: any) => Promise<any>>();
  constructor(private readonly prisma: PrismaService) {}
  register(provider: string, handler: (payload: any) => Promise<any>) {
    this.handlers.set(provider, handler);
  }
  async enqueue(provider: string, eventKey: string, payload: any) {
    return this.prisma.webhookInbox.upsert({
      where: { provider_eventKey: { provider, eventKey } },
      create: { provider, eventKey, payload },
      update: {},
    });
  }
  // A committed inbox row is the ACK boundary. Restarted processes reclaim expired leases.
  @Cron(CronExpression.EVERY_10_SECONDS)
  async drain() {
    const rows = await this.prisma.webhookInbox.findMany({
      where: {
        OR: [
          { status: "PENDING", availableAt: { lte: new Date() } },
          {
            status: "PROCESSING",
            lockedAt: { lt: new Date(Date.now() - 300_000) },
          },
        ],
      },
      orderBy: { createdAt: "asc" },
      take: 25,
    });
    for (const row of rows) {
      const handler = this.handlers.get(row.provider);
      if (!handler) continue;
      const lease = new Date();
      const claim = await this.prisma.webhookInbox.updateMany({
        where: { id: row.id, status: row.status, lockedAt: row.lockedAt },
        data: {
          status: "PROCESSING",
          lockedAt: lease,
          attempts: { increment: 1 },
        },
      });
      if (claim.count !== 1) continue;
      try {
        await handler(row.payload);
        await this.prisma.webhookInbox.updateMany({
          where: { id: row.id, lockedAt: lease, status: "PROCESSING" },
          data: {
            status: "COMPLETED",
            processedAt: new Date(),
            lastError: null,
          },
        });
      } catch (error) {
        const attempts = row.attempts + 1;
        const message = (error as Error).message.slice(0, 2000);
        await this.prisma.webhookInbox.updateMany({
          where: { id: row.id, lockedAt: lease, status: "PROCESSING" },
          data: {
            status: attempts >= 20 ? "FAILED" : "PENDING",
            lockedAt: null,
            lastError: message,
            availableAt: new Date(
              Date.now() + Math.min(3600, 2 ** attempts) * 1000,
            ),
          },
        });
        this.logger.error(`Webhook ${row.id} attempt ${attempts}: ${message}`);
      }
    }
  }
  listFailures() {
    return this.prisma.webhookInbox.findMany({
      where: { status: "FAILED" },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  }
  async retry(id: string) {
    return this.prisma.webhookInbox.updateMany({
      where: { id, status: "FAILED" },
      data: {
        status: "PENDING",
        attempts: 0,
        availableAt: new Date(),
        lockedAt: null,
      },
    });
  }
  /** Purge old completed inbox rows; failed rows stay for admin reconciliation. */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeCompleted() {
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const result = await this.prisma.webhookInbox.deleteMany({
      where: { status: "COMPLETED", createdAt: { lt: cutoff } },
    });
    if (result.count)
      this.logger.log(`Purged ${result.count} completed webhook inbox rows`);
    return result;
  }
}
