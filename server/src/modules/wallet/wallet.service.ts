import { randomUUID } from "crypto";
import { Injectable, HttpException, HttpStatus, Logger } from "@nestjs/common";
import { PrismaService } from "src/prismaClient/prisma.service";

/**
 * WalletService — ví nội bộ MegaMart.
 * Mọi thao tác cộng/trừ đều chạy trong Prisma transaction + idempotency
 * qua WalletTransaction.refundRequestId (@unique).
 */
@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Đảm bảo user luôn có ví (tạo lười). Chấp nhận tx để dùng chung transaction. */
  async getOrCreateWallet(userId: string, tx?: any) {
    if (!userId) {
      throw new HttpException(
        { success: false, message: "Không xác định được người dùng ví" },
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (!tx)
      return this.prisma.$transaction((client) =>
        this.getOrCreateWallet(userId, client),
      );
    const client = tx;
    await client.$executeRaw`INSERT INTO "Wallet" ("id", "userId", "balance", "currency", "status", "createdAt", "updatedAt")
      VALUES (${randomUUID()}, ${userId}, 0, 'VND', 'ACTIVE', NOW(), NOW()) ON CONFLICT ("userId") DO NOTHING`;
    await client.$queryRaw`SELECT "id" FROM "Wallet" WHERE "userId" = ${userId} FOR UPDATE`;
    const wallet = await client.wallet.findUniqueOrThrow({ where: { userId } });
    if (wallet.status === "LOCKED") {
      throw new HttpException(
        { success: false, message: "Ví đang bị khóa, liên hệ CSKH" },
        HttpStatus.FORBIDDEN,
      );
    }
    return wallet;
  }

  /** Cộng tiền ví (hoàn tiền). Idempotent theo refundRequestId. */
  async credit(
    userId: string,
    amount: number | bigint,
    refundRequestId?: string,
    type = "REFUND",
    description?: string,
    orderId?: string,
    tx?: any,
  ) {
    if (!Number.isSafeInteger(Number(amount)) || Number(amount) <= 0)
      throw new HttpException(
        { success: false, message: "Số tiền phải là số nguyên dương" },
        HttpStatus.BAD_REQUEST,
      );
    const amt = BigInt(amount);
    if (amt <= 0n)
      throw new HttpException(
        { success: false, message: "Số tiền cộng ví không hợp lệ" },
        HttpStatus.BAD_REQUEST,
      );

    const run = async (client: any) => {
      if (refundRequestId)
        await client.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`wallet-credit:${refundRequestId}`}, 0))::text`;
      // Idempotency: đã có transaction cho refundRequest này -> trả về luôn, không cộng lần 2
      if (refundRequestId) {
        const existed = await client.walletTransaction.findUnique({
          where: { refundRequestId },
        });
        if (existed) return existed;
      }
      const wallet = await this.getOrCreateWallet(userId, client);
      const before = BigInt(wallet.balance || 0);
      const after = before + amt;
      await client.wallet.update({
        where: { id: wallet.id },
        data: { balance: after },
      });
      return await client.walletTransaction.create({
        data: {
          walletId: wallet.id,
          type,
          amount: amt,
          balanceBefore: before,
          balanceAfter: after,
          orderId: orderId || null,
          refundRequestId: refundRequestId || null,
          description: (description || `Hoàn tiền ${amt}₫`).slice(0, 2000),
        },
      });
    };

    if (tx) return run(tx);
    return (this.prisma as any).$transaction((client: any) => run(client));
  }

  /** Trừ tiền ví khi checkout. Kiểm tra số dư khả dụng, atomic. */
  async debit(
    userId: string,
    amount: number | bigint,
    orderId?: string,
    type = "PAYMENT",
    description?: string,
    tx?: any,
  ) {
    if (!Number.isSafeInteger(Number(amount)) || Number(amount) <= 0)
      throw new HttpException(
        { success: false, message: "Số tiền phải là số nguyên dương" },
        HttpStatus.BAD_REQUEST,
      );
    const amt = BigInt(amount);
    if (amt <= 0n)
      throw new HttpException(
        { success: false, message: "Số tiền trừ ví không hợp lệ" },
        HttpStatus.BAD_REQUEST,
      );

    const run = async (client: any) => {
      const wallet = await this.getOrCreateWallet(userId, client);
      const before = BigInt(wallet.balance || 0);
      if (before < amt) {
        throw new HttpException(
          {
            success: false,
            message: `Số dư ví không đủ (khả dụng ${before}₫, cần ${amt}₫)`,
          },
          HttpStatus.BAD_REQUEST,
        );
      }
      const after = before - amt;
      // Optimistic lock: chỉ trừ khi balance chưa đổi bởi luồng khác
      const locked = await client.wallet.updateMany({
        where: { id: wallet.id, balance: before },
        data: { balance: after },
      });
      if (locked.count !== 1) {
        throw new HttpException(
          { success: false, message: "Ví vừa thay đổi, vui lòng thử lại" },
          HttpStatus.CONFLICT,
        );
      }
      return client.walletTransaction.create({
        data: {
          walletId: wallet.id,
          type,
          amount: amt,
          balanceBefore: before,
          balanceAfter: after,
          orderId: orderId || null,
          description: (description || `Thanh toán đơn hàng ${amt}₫`).slice(
            0,
            2000,
          ),
        },
      });
    };

    if (tx) return run(tx);
    return (this.prisma as any).$transaction((client: any) => run(client));
  }

  /** Lấy số dư + lịch sử biến động cho client /profile/wallet. */
  async getWalletByUserId(userId: string) {
    const wallet = await this.getOrCreateWallet(userId);
    const transactions = await (this.prisma as any).walletTransaction.findMany({
      where: { walletId: wallet.id },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return {
      ...wallet,
      balance: Number(wallet.balance || 0),
      transactions: (transactions || []).map((t: any) => ({
        ...t,
        amount: Number(t.amount || 0),
        balanceBefore: Number(t.balanceBefore || 0),
        balanceAfter: Number(t.balanceAfter || 0),
      })),
    };
  }
}
