import {
  Injectable,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "src/prismaClient/prisma.service";

export const REDEEMABLE_REWARDS = [
  {
    id: "v1",
    name: "Giảm 20.000đ",
    pointsCost: 200,
    codePrefix: "POINT20K",
    value: 20000,
    minOrder: 200000,
    type: "FIXED",
  },
  {
    id: "v2",
    name: "Giảm 50.000đ",
    pointsCost: 450,
    codePrefix: "POINT50K",
    value: 50000,
    minOrder: 500000,
    type: "FIXED",
  },
  {
    id: "v3",
    name: "Giảm 100.000đ",
    pointsCost: 850,
    codePrefix: "POINT100K",
    value: 100000,
    minOrder: 1000000,
    type: "FIXED",
  },
  {
    id: "v4",
    name: "Giảm 200.000đ",
    pointsCost: 1600,
    codePrefix: "POINT200K",
    value: 200000,
    minOrder: 2000000,
    type: "FIXED",
  },
  {
    id: "v5",
    name: "Freeship 30K",
    pointsCost: 100,
    codePrefix: "POINTSHIP",
    value: 30000,
    minOrder: 0,
    type: "FREESHIP",
  },
];

@Injectable()
export class LoyaltyService {
  private readonly logger = new Logger(LoyaltyService.name);
  constructor(private readonly prisma: PrismaService) {}

  async getLoyaltySummary(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { loyaltyPoints: true, lifetimePoints: true },
    });
    if (!user) throw new HttpException("User not found", HttpStatus.NOT_FOUND);

    const transactions = await (this.prisma as any).loyaltyTransaction.findMany(
      {
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 50,
      },
    );

    const redeemedVouchers = await (
      this.prisma as any
    ).redeemedVoucher.findMany({
      where: { userId },
      include: { voucher: true },
      orderBy: { createdAt: "desc" },
    });

    return {
      totalPoints: user.loyaltyPoints,
      lifetimePoints: user.lifetimePoints,
      transactions,
      redeemedVouchers: redeemedVouchers.map((rv: any) => ({
        ...rv,
        isUsed: rv.voucher.usedCount >= (rv.voucher.usageLimit || 1),
      })),
    };
  }

  /** Cộng điểm từ đơn hàng (Idempotent). */
  async awardOrderPoints(orderId: string, tx?: any) {
    const client = tx || this.prisma;
    const order = await client.order.findUnique({ where: { id: orderId } });
    if (!order || !order.userId) return;
    if (Number(order.total || 0) <= 0) return;

    const idempotencyKey = `order-award-${orderId}`;
    const existed = await client.loyaltyTransaction.findUnique({
      where: { idempotencyKey },
    });
    if (existed) return;

    const points = Math.max(1, Math.floor(Number(order.total || 0) / 10000));

    const run = async (p: any) => {
      const user = await p.user.findUnique({
        where: { id: order.userId },
        select: { id: true, loyaltyPoints: true, lifetimePoints: true },
      });
      // User đã bị xóa: bỏ qua cộng điểm để không rollback transaction ngoài.
      if (!user) return;

      // Lấy số dư từ kết quả update (atomic) thay vì snapshot đọc trước đó.
      const updatedUser = await p.user.update({
        where: { id: user.id },
        data: {
          loyaltyPoints: { increment: points },
          lifetimePoints: { increment: points },
        },
      });
      const after = Number(updatedUser.loyaltyPoints);
      const before = after - points;

      try {
        const txRow = await p.loyaltyTransaction.create({
          data: {
            userId: user.id,
            amount: points,
            type: "EARN",
            description: `Tích ${points} điểm từ đơn hàng #${order.code || orderId.slice(-8)}`,
            orderId,
            idempotencyKey,
            balanceBefore: before,
            balanceAfter: after,
            expiresAt: this.nextExpiry(),
          },
        });
        await p.loyaltyPointLot
          .create({
            data: {
              userId: user.id,
              orderId,
              idempotencyKey: `lot:${idempotencyKey}`,
              points,
              remainingPoints: points,
              expiresAt: txRow.expiresAt || this.nextExpiry(),
            },
          })
          .catch((e: any) => {
            if (e?.code !== "P2002") throw e;
          });
      } catch (e: any) {
        // Race: luồng khác đã ghi idempotencyKey trước -> coi như đã cộng điểm.
        if (e?.code === "P2002") return;
        throw e;
      }
    };

    // client có thể là tx của caller (không có $transaction) -> chạy trực tiếp
    // để nhập vào transaction ngoài, giữ nguyên tử toàn bộ chuyển trạng thái.
    if (typeof client.$transaction === "function") {
      await client.$transaction(run);
    } else {
      await run(client);
    }
    this.logger.log(
      `Awarded ${points} points to user ${order.userId} for order ${orderId}`,
    );
  }

  /**
   * Thu hồi điểm đã cộng cho đơn khi đơn bị hủy/hoàn tiền.
   * - full=true (default khi không có key): thu hồi toàn bộ điểm đơn (hủy/FAILED).
   * - full=false: thu hồi tỷ lệ theo tổng tiền đã hoàn, dùng cho hoàn một phần.
   * Idempotent theo idempotencyKey; không để số dư âm.
   */
  async revokeOrderPoints(
    orderId: string,
    tx?: any,
    opts: { full?: boolean; idempotencyKey?: string } = {},
  ) {
    const run = async (p: any) => {
      const awardKey = `order-award-${orderId}`;
      const revokeKey = opts.idempotencyKey || `order-revoke-${orderId}`;
      const award = await p.loyaltyTransaction.findUnique({
        where: { idempotencyKey: awardKey },
      });
      if (!award || award.amount <= 0) return;
      const existed = await p.loyaltyTransaction.findUnique({
        where: { idempotencyKey: revokeKey },
      });
      if (existed) return;

      const order = await p.order.findUnique({
        where: { id: orderId },
        select: {
          total: true,
          payments: { select: { refundedAmount: true, status: true } },
        },
      });
      const full = opts.full ?? !opts.idempotencyKey;
      let target = award.amount;
      if (!full && order) {
        const total = Number(order.total || 0);
        const refunded = (order.payments || []).reduce(
          (s: number, pay: any) => s + Number(pay.refundedAmount || 0),
          0,
        );
        const items = await p.orderItem.findMany({
          where: { orderId },
          select: { variantId: true, price: true },
        });
        const allocations = await p.orderStockAllocation.findMany({
          where: { orderId, returnedQuantity: { gt: 0 } },
          select: { variantId: true, returnedQuantity: true },
        });
        const returnedValue = allocations.reduce((s: number, a: any) => {
          const oi = items.find((i: any) => i.variantId === a.variantId);
          return s + (oi ? Number(oi.price) * Number(a.returnedQuantity) : 0);
        }, 0);
        const basis = Math.max(refunded, returnedValue);
        target =
          total > 0
            ? Math.max(
                0,
                Math.min(award.amount, Math.floor((award.amount * basis) / total)),
              )
            : 0;
      }
      const priorRows = await p.loyaltyTransaction.findMany({
        where: {
          orderId,
          type: "ADJUST",
          amount: { lt: 0 },
          OR: [
            { idempotencyKey: { startsWith: "order-revoke" } },
            { idempotencyKey: { startsWith: "order-refund-points" } },
            { idempotencyKey: { startsWith: "order-return-points" } },
          ],
        },
        select: { amount: true },
      });
      const already = priorRows.reduce(
        (s: number, row: any) => s + Math.abs(row.amount),
        0,
      );
      const delta = target - already;
      if (delta <= 0) return;

      const userId = award.userId;
      await p.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const user = await p.user.findUnique({
        where: { id: userId },
        select: { loyaltyPoints: true, lifetimePoints: true },
      });
      if (!user) return;
      // Two concurrent actions can wait on the same user row; re-check after lock.
      const existedAfter = await p.loyaltyTransaction.findUnique({
        where: { idempotencyKey: revokeKey },
      });
      if (existedAfter) return;

      const reversed = Math.min(delta, Math.max(0, user.loyaltyPoints));
      const lifetimeReversed = Math.min(
        delta,
        Math.max(0, user.lifetimePoints),
      );
      await p.user.update({
        where: { id: userId },
        data: {
          loyaltyPoints: { decrement: reversed },
          lifetimePoints: { decrement: lifetimeReversed },
        },
      });
      await p.loyaltyTransaction.create({
        data: {
          userId,
          amount: -reversed,
          type: "ADJUST",
          description: full
            ? `Thu hồi ${reversed} điểm do đơn ${orderId} bị hủy/hoàn`
            : `Thu hồi ${reversed} điểm theo hoàn tiền đơn ${orderId}`,
          orderId,
          idempotencyKey: revokeKey,
          balanceBefore: user.loyaltyPoints,
          balanceAfter: user.loyaltyPoints - reversed,
        },
      });
      await this.consumeLotsFIFO(p, userId, reversed);
    };

    if (tx) return run(tx);
    return this.prisma.$transaction(run);
  }

  /** Admin tặng hoặc điều chỉnh điểm. */
  async adminAdjustPoints(
    userId: string,
    amount: number,
    reason: string,
    type = "BONUS",
  ) {
    const amt = Math.round(amount);
    if (amt === 0) return;

    return await this.prisma.$transaction(async (p: any) => {
      const user = await p.user.findUnique({
        where: { id: userId },
        select: { id: true, loyaltyPoints: true, lifetimePoints: true },
      });
      if (!user) throw new NotFoundException("Không tìm thấy khách hàng");

      const before = user.loyaltyPoints;
      const after = before + amt;

      await p.user.update({
        where: { id: userId },
        data: {
          loyaltyPoints: { increment: amt },
          // Chỉ tăng lifetime nếu là cộng điểm (không giảm lifetime khi trừ điểm điều chỉnh)
          lifetimePoints: amt > 0 ? { increment: amt } : undefined,
        },
      });

      const txRow = await p.loyaltyTransaction.create({
        data: {
          userId,
          amount: amt,
          type,
          description: `[Admin] ${reason}`,
          balanceBefore: before,
          balanceAfter: after,
          expiresAt: amt > 0 ? this.nextExpiry() : null,
        },
      });
      if (amt > 0) {
        await p.loyaltyPointLot.create({
          data: {
            userId,
            idempotencyKey: `lot:admin:${txRow.id}`,
            points: amt,
            remainingPoints: amt,
            expiresAt: txRow.expiresAt || this.nextExpiry(),
          },
        });
      } else {
        await this.consumeLotsFIFO(p, userId, -amt);
      }
      return txRow;
    });
  }

  /** Đổi điểm lấy voucher thật trong DB. */
  async redeemVoucher(userId: string, templateId: string) {
    const template = REDEEMABLE_REWARDS.find((r) => r.id === templateId);
    if (!template)
      throw new HttpException(
        "Phần thưởng không hợp lệ",
        HttpStatus.BAD_REQUEST,
      );

    return await this.prisma.$transaction(async (p: any) => {
      const user = await p.user.findUnique({
        where: { id: userId },
        select: { id: true, loyaltyPoints: true },
      });
      if (user.loyaltyPoints < template.pointsCost) {
        throw new HttpException(
          `Không đủ điểm (cần ${template.pointsCost}, có ${user.loyaltyPoints})`,
          HttpStatus.BAD_REQUEST,
        );
      }

      const before = user.loyaltyPoints;
      const after = before - template.pointsCost;
      const code = `${template.codePrefix}-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

      // 1. Trừ điểm user
      await p.user.update({
        where: { id: userId },
        data: { loyaltyPoints: { decrement: template.pointsCost } },
      });

      // 2. Ghi log transaction
      await p.loyaltyTransaction.create({
        data: {
          userId,
          amount: -template.pointsCost,
          type: "REDEEM",
          description: `Đổi phần thưởng: ${template.name}`,
          balanceBefore: before,
          balanceAfter: after,
        },
      });
      await this.consumeLotsFIFO(p, userId, template.pointsCost);

      // 3. Tạo voucher thật trong DB
      const voucher = await p.voucher.create({
        data: {
          code,
          title: `Loyalty: ${template.name}`,
          description: `Đổi từ điểm thưởng MegaMart. ${template.minOrder > 0 ? `Đơn từ ${template.minOrder.toLocaleString()}đ` : ""}`,
          type: template.type,
          value: template.value,
          minOrderValue: template.minOrder,
          usageLimit: 1,
          usagePerUser: 1,
          active: true,
          assignedUserId: userId,
          endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 ngày
        },
      });

      // 4. Lưu liên kết đổi quà
      await p.redeemedVoucher.create({
        data: {
          userId,
          voucherId: voucher.id,
          rewardTemplateId: templateId,
          pointsCost: template.pointsCost,
          code,
          status: "ACTIVE",
        },
      });

      return {
        success: true,
        code,
        message: `Đổi thành công! Mã của bạn là ${code}`,
      };
    });
  }

  private nextExpiry(): Date {
    const raw = Number(process.env.LOYALTY_POINTS_EXPIRY_DAYS ?? 365);
    const days =
      Number.isFinite(raw) && raw > 0 ? Math.min(raw, 3650) : 365;
    return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  }

  /** Consume point lots FIFO (nearest expiry first). No-op if lots are missing (legacy). */
  private async consumeLotsFIFO(p: any, userId: string, points: number) {
    let need = Math.max(0, points);
    if (!need) return;
    const lots = await p.loyaltyPointLot.findMany({
      where: { userId, remainingPoints: { gt: 0 } },
      orderBy: [{ expiresAt: "asc" }, { earnedAt: "asc" }, { id: "asc" }],
    });
    for (const lot of lots) {
      if (need <= 0) break;
      const take = Math.min(lot.remainingPoints, need);
      await p.loyaltyPointLot.update({
        where: { id: lot.id },
        data: { remainingPoints: { decrement: take } },
      });
      need -= take;
    }
  }

  /** Expiry of point lots. Idempotent per lot via transaction key. */
  async expirePoints(now: Date = new Date()) {
    const lots = await this.prisma.loyaltyPointLot.findMany({
      where: { remainingPoints: { gt: 0 }, expiresAt: { lte: now } },
      orderBy: { expiresAt: "asc" },
      take: 500,
    });
    let expiredLots = 0;
    let expiredPoints = 0;
    for (const lot of lots) {
      await this.prisma.$transaction(async (tx: any) => {
        await tx.loyaltyPointLot.updateMany({
          where: { id: lot.id, remainingPoints: { gt: 0 } },
          data: { remainingPoints: 0 },
        });
        const key = `expire:${lot.id}`;
        const duplicate = await tx.loyaltyTransaction.findUnique({
          where: { idempotencyKey: key },
        });
        if (duplicate) return;
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${lot.userId} FOR UPDATE`;
        const user = await tx.user.findUnique({
          where: { id: lot.userId },
          select: { loyaltyPoints: true },
        });
        if (!user) return;
        const deduct = Math.min(lot.remainingPoints, Math.max(0, user.loyaltyPoints));
        if (deduct > 0) {
          await tx.user.update({
            where: { id: lot.userId },
            data: { loyaltyPoints: { decrement: deduct } },
          });
        }
        await tx.loyaltyTransaction.create({
          data: {
            userId: lot.userId,
            amount: -deduct,
            type: "EXPIRE",
            description: `Hết hạn ${lot.remainingPoints} điểm (thực trừ ${deduct})`,
            orderId: lot.orderId || null,
            idempotencyKey: key,
            balanceBefore: user.loyaltyPoints,
            balanceAfter: user.loyaltyPoints - deduct,
          },
        });
        expiredLots++;
        expiredPoints += deduct;
      });
    }
    if (expiredLots)
      this.logger.log(
        `Expired ${expiredPoints} points across ${expiredLots} lots`,
      );
    return { expiredLots, expiredPoints };
  }
}
