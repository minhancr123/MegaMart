import { Injectable, HttpException, HttpStatus } from "@nestjs/common";
import { PrismaService } from "src/prismaClient/prisma.service";
import { hash } from "bcryptjs";

@Injectable()
export class ShippersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Chỉ expose thông tin shipper an toàn cho khách hàng. */
  public toPublicShipper(user: any) {
    if (!user) return null;
    const profile = user.shipperProfile || null;
    return {
      id: user.id,
      name: user.name || "Shipper MegaMart",
      phone: profile?.phone || null,
      vehiclePlate: profile?.vehiclePlate || null,
      avatarUrl: profile?.avatarUrl || user.avatarUrl || null,
      isActive: profile?.isActive ?? false,
    };
  }

  /** Load-balancing đơn giản: chọn shipper active có ít đơn SHIPPING nhất, hòa thì random. */
  async getLeastBusyActiveShipper(tx?: any) {
    const client = tx || this.prisma;
    const shippers = await client.user.findMany({
      where: { role: "SHIPPER" as any, shipperProfile: { isActive: true } },
      include: {
        shipperProfile: true,
        _count: {
          select: { assignedOrders: { where: { status: "SHIPPING" as any } } },
        },
      },
    });
    if (!shippers.length) return null;
    const min = Math.min(
      ...shippers.map((s: any) => s._count?.assignedOrders || 0),
    );
    const candidates = shippers.filter(
      (s: any) => (s._count?.assignedOrders || 0) === min,
    );
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  /** Lấy shipper hợp lệ và đang hoạt động để phân công/bàn giao. */
  async getActiveShipperById(userId: string, tx?: any) {
    const client = tx || this.prisma;
    const user = await client.user.findUnique({
      where: { id: userId },
      include: { shipperProfile: true },
    });
    if (!user || String(user.role) !== "SHIPPER") {
      throw new HttpException(
        { success: false, message: "Tài khoản không phải shipper" },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!user.shipperProfile) {
      throw new HttpException(
        {
          success: false,
          message:
            "Shipper chưa có hồ sơ (SĐT/biển số). Vào Quản lý shipper để bổ sung và kích hoạt.",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!user.shipperProfile.isActive) {
      throw new HttpException(
        {
          success: false,
          message: "Shipper đang ngừng hoạt động, hãy chọn shipper khác",
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    return user;
  }

  async listShippers() {
    const shippers = await this.prisma.user.findMany({
      where: { role: "SHIPPER" as any },
      include: {
        shipperProfile: true,
        _count: {
          select: {
            assignedOrders: {
              where: {
                status: { in: ["PROCESSING", "CONFIRMED", "SHIPPING"] as any },
              },
            },
          },
        },
      },
      orderBy: { name: "asc" },
    });
    return shippers.map((s: any) => ({
      ...this.toPublicShipper(s),
      email: s.email,
      hasProfile: !!s.shipperProfile,
      activeOrders: s._count?.assignedOrders || 0,
    }));
  }

  /** Admin tạo tài khoản shipper kèm hồ sơ hoạt động ngay. */
  async createShipper(dto: {
    email?: string;
    password?: string;
    name?: string;
    phone?: string;
    vehiclePlate?: string;
    isActive?: boolean;
  }) {
    const email = String(dto.email || "").trim().toLowerCase();
    const password = String(dto.password || "");
    const phone = String(dto.phone || "").trim();
    const vehiclePlate = String(dto.vehiclePlate || "").trim().toUpperCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpException(
        { success: false, message: "Email shipper không hợp lệ" },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (password.length < 6) {
      throw new HttpException(
        { success: false, message: "Mật khẩu shipper tối thiểu 6 ký tự" },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!phone || !vehiclePlate) {
      throw new HttpException(
        { success: false, message: "Số điện thoại và biển số xe là bắt buộc" },
        HttpStatus.BAD_REQUEST,
      );
    }
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new HttpException(
        { success: false, message: "Email này đã được sử dụng" },
        HttpStatus.CONFLICT,
      );
    }
    const passwordHash = await hash(password, 12);
    const created = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        name: String(dto.name || "").trim() || "Shipper MegaMart",
        role: "SHIPPER" as any,
        shipperProfile: {
          create: {
            phone,
            vehiclePlate,
            isActive: dto.isActive ?? true,
          },
        },
      },
      include: { shipperProfile: true },
    });
    return {
      ...this.toPublicShipper(created),
      email: created.email,
      hasProfile: true,
      activeOrders: 0,
    };
  }

  async upsertProfile(
    targetUserId: string,
    dto: {
      phone?: string;
      vehiclePlate?: string;
      avatarUrl?: string;
      isActive?: boolean;
      name?: string;
    },
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!user)
      throw new HttpException(
        { success: false, message: "Không tìm thấy shipper" },
        HttpStatus.NOT_FOUND,
      );
    if (String(user.role) !== "SHIPPER") {
      throw new HttpException(
        { success: false, message: "Tài khoản này không phải shipper" },
        HttpStatus.BAD_REQUEST,
      );
    }
    const phone = String(dto.phone || "").trim();
    const vehiclePlate = String(dto.vehiclePlate || "").trim().toUpperCase();
    if (!phone || !vehiclePlate) {
      throw new HttpException(
        { success: false, message: "Số điện thoại và biển số xe là bắt buộc" },
        HttpStatus.BAD_REQUEST,
      );
    }
    const profile = await (this.prisma as any).shipperProfile.upsert({
      where: { userId: targetUserId },
      create: {
        userId: targetUserId,
        phone,
        vehiclePlate,
        avatarUrl: dto.avatarUrl || null,
        isActive: dto.isActive ?? true,
      },
      update: {
        phone,
        vehiclePlate,
        avatarUrl: dto.avatarUrl || null,
        isActive: dto.isActive ?? true,
      },
    });
    if (dto.name && String(dto.name).trim()) {
      await this.prisma.user.update({
        where: { id: targetUserId },
        data: { name: String(dto.name).trim() },
      });
    }
    return profile;
  }
}
