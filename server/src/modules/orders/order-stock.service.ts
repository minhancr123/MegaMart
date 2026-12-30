import {
  BadRequestException,
  ConflictException,
  Injectable,
} from "@nestjs/common";
import { randomUUID } from "crypto";

@Injectable()
export class OrderStockService {
  async lockVariants(tx: any, items: Array<{ variantId: string }>) {
    for (const id of [...new Set(items.map((i) => i.variantId))].sort()) {
      await tx.$queryRaw`SELECT "id" FROM "Variant" WHERE "id" = ${id} FOR UPDATE`;
    }
  }

  /**
   * Allocate cart lines across warehouses (greedy by warehouse id), letting a
   * single order ship from multiple configured warehouses/parcels.
   */
  async planWarehouses(
    client: any,
    items: Array<{ variantId: string; quantity: number; variant?: any }>,
  ) {
    const variantIds = [...new Set(items.map((i) => i.variantId))];
    const warehouses = await client.warehouse.findMany({
      where: {
        isActive: true,
        ghnDistrictId: { not: null },
        ghnShopId: { not: null },
      },
      orderBy: [{ id: "asc" }],
      include: { inventories: { where: { variantId: { in: variantIds } } } },
    });
    if (!warehouses.length) {
      throw new BadRequestException(
        "Chưa có kho hoạt động được cấu hình GHN để phân bổ đơn hàng.",
      );
    }
    const allocations: Array<{
      variantId: string;
      warehouseId: string;
      quantity: number;
    }> = [];
    const sortedItems = [...items].sort((a, b) =>
      a.variantId.localeCompare(b.variantId),
    );
    for (const item of sortedItems) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0)
        throw new BadRequestException("Số lượng phải là số nguyên dương");
      let need = item.quantity;
      for (const w of warehouses) {
        if (need <= 0) break;
        const row = w.inventories.find(
          (r: any) => r.variantId === item.variantId,
        );
        const avail = row
          ? Math.max(0, row.quantity - row.reservedQuantity)
          : 0;
        if (avail <= 0) continue;
        const take = Math.min(avail, need);
        allocations.push({
          variantId: item.variantId,
          warehouseId: w.id,
          quantity: take,
        });
        need -= take;
      }
      if (need > 0) {
        const label =
          item.variant?.product?.name || item.variant?.sku || item.variantId;
        throw new BadRequestException(
          `Không đủ tồn kho khả dụng cho "${label}" (thiếu ${need}). Cần điều chuyển hoặc nhập thêm.`,
        );
      }
    }
    const byWarehouse = new Map<
      string,
      { variantId: string; quantity: number }[]
    >();
    for (const a of allocations) {
      if (!byWarehouse.has(a.warehouseId)) byWarehouse.set(a.warehouseId, []);
      byWarehouse.get(a.warehouseId)!.push({
        variantId: a.variantId,
        quantity: a.quantity,
      });
    }
    const shipments = warehouses
      .filter((w: any) => byWarehouse.has(w.id))
      .map((w: any) => ({
        warehouseId: w.id,
        warehouse: w,
        items: byWarehouse.get(w.id)!,
      }));
    return { allocations, shipments };
  }

  /** Reserve stock for a planned multi-warehouse allocation. */
  async reserveAllocations(
    tx: any,
    orderId: string,
    allocations: Array<{
      variantId: string;
      warehouseId: string;
      quantity: number;
    }>,
  ) {
    await this.lockVariants(tx, allocations);
    const sorted = [...allocations].sort(
      (a, b) =>
        a.warehouseId.localeCompare(b.warehouseId) ||
        a.variantId.localeCompare(b.variantId),
    );
    for (const a of sorted) {
      const qty = a.quantity;
      const held =
        await tx.$executeRaw`UPDATE "WarehouseInventory" SET "reservedQuantity" = "reservedQuantity" + ${qty}, "updatedAt" = NOW()
        WHERE "warehouseId" = ${a.warehouseId} AND "variantId" = ${a.variantId} AND "quantity" - "reservedQuantity" >= ${qty}`;
      if (Number(held) !== 1)
        throw new ConflictException("Tồn kho vừa thay đổi. Vui lòng thử lại.");
      const totalHeld =
        await tx.$executeRaw`UPDATE "Variant" SET "reservedQuantity" = "reservedQuantity" + ${qty}, "updatedAt" = NOW()
        WHERE "id" = ${a.variantId} AND "stock" - "reservedQuantity" >= ${qty}`;
      if (Number(totalHeld) !== 1)
        throw new ConflictException("Tồn tổng không đủ. Cần đối soát kho.");
      await tx.orderStockAllocation.create({
        data: {
          orderId,
          variantId: a.variantId,
          warehouseId: a.warehouseId,
          quantity: qty,
        },
      });
    }
  }

  async selectWarehouse(
    client: any,
    items: Array<{ variantId: string; quantity: number }>,
  ) {
    const variantIds = [...new Set(items.map((i) => i.variantId))];
    const warehouses = await client.warehouse.findMany({
      where: { isActive: true },
      orderBy: { id: "asc" },
      include: {
        inventories: {
          where: { variantId: { in: variantIds } },
        },
      },
    });
    const warehouse = warehouses.find((w: any) =>
      items.every((i) => {
        const row = w.inventories.find((r: any) => r.variantId === i.variantId);
        return row && row.quantity - row.reservedQuantity >= i.quantity;
      }),
    );
    if (!warehouse)
      throw new BadRequestException(
        "Không có một kho đủ hàng cho đơn. Vui lòng tách đơn hoặc điều chuyển hàng trước.",
      );
    if (!warehouse.ghnDistrictId || !warehouse.ghnShopId)
      throw new BadRequestException(
        `Kho ${warehouse.code} chưa có mã quận/cửa hàng GHN để báo cước.`,
      );
    return warehouse;
  }

  async reserve(
    tx: any,
    orderId: string,
    warehouseId: string,
    items: Array<{ variantId: string; quantity: number }>,
    alreadyHeld = false,
  ) {
    await this.lockVariants(tx, items);
    for (const item of [...items].sort((a, b) =>
      a.variantId.localeCompare(b.variantId),
    )) {
      const qty = item.quantity;
      if (!Number.isInteger(qty) || qty <= 0)
        throw new BadRequestException("Số lượng phải là số nguyên dương");
      if (alreadyHeld) {
        const aggregate = await tx.variant.findUniqueOrThrow({
          where: { id: item.variantId },
        });
        const warehouseHolds = await tx.warehouseInventory.aggregate({
          where: { variantId: item.variantId },
          _sum: { reservedQuantity: true },
        });
        if (
          aggregate.reservedQuantity -
            (warehouseHolds._sum.reservedQuantity || 0) <
          qty
        )
          throw new ConflictException(
            "Không đủ tồn giữ cũ chưa phân bổ. Cần đối soát trước.",
          );
      }
      const held =
        await tx.$executeRaw`UPDATE "WarehouseInventory" SET "reservedQuantity" = "reservedQuantity" + ${qty}, "updatedAt" = NOW()
        WHERE "warehouseId" = ${warehouseId} AND "variantId" = ${item.variantId} AND "quantity" - "reservedQuantity" >= ${qty}`;
      if (Number(held) !== 1)
        throw new ConflictException("Tồn kho vừa thay đổi. Vui lòng thử lại.");
      if (!alreadyHeld) {
        const totalHeld =
          await tx.$executeRaw`UPDATE "Variant" SET "reservedQuantity" = "reservedQuantity" + ${qty}, "updatedAt" = NOW()
          WHERE "id" = ${item.variantId} AND "stock" - "reservedQuantity" >= ${qty}`;
        if (Number(totalHeld) !== 1)
          throw new ConflictException("Tồn tổng không đủ. Cần đối soát kho.");
      }
      await tx.orderStockAllocation.create({
        data: {
          orderId,
          variantId: item.variantId,
          warehouseId,
          quantity: qty,
        },
      });
    }
  }

  async release(
    tx: any,
    orderId: string,
    items: Array<{ variantId: string; quantity: number }>,
  ) {
    await this.lockVariants(tx, items);
    const allocations = await tx.orderStockAllocation.findMany({
      where: { orderId, status: "RESERVED" },
    });
    for (const a of allocations) {
      const changed =
        await tx.$executeRaw`UPDATE "WarehouseInventory" SET "reservedQuantity" = "reservedQuantity" - ${a.quantity}, "updatedAt" = NOW()
        WHERE "warehouseId" = ${a.warehouseId} AND "variantId" = ${a.variantId} AND "reservedQuantity" >= ${a.quantity}`;
      if (Number(changed) !== 1)
        throw new ConflictException(
          "Tồn giữ theo kho không khớp. Cần đối soát.",
        );
      await tx.orderStockAllocation.update({
        where: { id: a.id },
        data: { status: "RELEASED" },
      });
    }
    // Legacy pre-migration orders have aggregate holds but no warehouse allocation.
    for (const i of items) {
      const aggregate = await tx.variant.findUniqueOrThrow({
        where: { id: i.variantId },
      });
      const warehouseHolds = await tx.warehouseInventory.aggregate({
        where: { variantId: i.variantId },
        _sum: { reservedQuantity: true },
      });
      if (
        aggregate.reservedQuantity -
          (warehouseHolds._sum.reservedQuantity || 0) <
        i.quantity
      )
        throw new ConflictException(
          "Tồn giữ của đơn không khớp; không được xả hàng giữ của đơn khác.",
        );
      const changed =
        await tx.$executeRaw`UPDATE "Variant" SET "reservedQuantity" = "reservedQuantity" - ${i.quantity}, "updatedAt" = NOW()
        WHERE "id" = ${i.variantId} AND "reservedQuantity" >= ${i.quantity}`;
      if (Number(changed) !== 1)
        throw new ConflictException(
          "Tồn giữ tổng không khớp. Cần đối soát trước khi hủy.",
        );
    }
  }

  async ship(tx: any, order: any) {
    await this.lockVariants(tx, order.items);
    const allocations = await tx.orderStockAllocation.findMany({
      where: { orderId: order.id, status: "RESERVED" },
      orderBy: { variantId: "asc" },
    });
    if (
      !allocations.length ||
      order.items.some(
        (i: any) =>
          allocations
            .filter((a: any) => a.variantId === i.variantId)
            .reduce((n: number, a: any) => n + a.quantity, 0) !== i.quantity,
      )
    ) {
      throw new BadRequestException(
        "Đơn chưa có phân bổ kho hợp lệ. Cần phân bổ đơn cũ trước khi xuất.",
      );
    }
    for (const a of allocations) {
      const moved =
        await tx.$executeRaw`UPDATE "WarehouseInventory" SET "quantity" = "quantity" - ${a.quantity}, "reservedQuantity" = "reservedQuantity" - ${a.quantity}, "updatedAt" = NOW()
        WHERE "warehouseId" = ${a.warehouseId} AND "variantId" = ${a.variantId} AND "quantity" >= ${a.quantity} AND "reservedQuantity" >= ${a.quantity}`;
      const total =
        await tx.$executeRaw`UPDATE "Variant" SET "stock" = "stock" - ${a.quantity}, "reservedQuantity" = "reservedQuantity" - ${a.quantity}, "updatedAt" = NOW()
        WHERE "id" = ${a.variantId} AND "stock" >= ${a.quantity} AND "reservedQuantity" >= ${a.quantity}`;
      if (Number(moved) !== 1 || Number(total) !== 1)
        throw new ConflictException("Tồn xuất không khớp. Cần đối soát kho.");
      const lots = await tx.lot.findMany({
        where: {
          warehouseId: a.warehouseId,
          variantId: a.variantId,
          status: "ACTIVE",
          quantity: { gt: 0 },
          OR: [{ expiryDate: null }, { expiryDate: { gt: new Date() } }],
        },
        orderBy: [
          { expiryDate: { sort: "asc", nulls: "last" } },
          { id: "asc" },
        ],
      });
      const tracked = await tx.lot.count({
        where: { warehouseId: a.warehouseId, variantId: a.variantId },
      });
      let need = a.quantity;
      const consumed: Array<{ lotId: string; quantity: number }> = [];
      for (const lot of lots) {
        const take = Math.min(lot.quantity, need);
        if (!take) break;
        await tx.lot.update({
          where: { id: lot.id },
          data: {
            quantity: { decrement: take },
            status: lot.quantity === take ? "EXHAUSTED" : "ACTIVE",
          },
        });
        consumed.push({ lotId: lot.id, quantity: take });
        need -= take;
      }
      if (tracked && need > 0)
        throw new BadRequestException(
          "Không đủ hàng trong lô còn hạn và được phép bán.",
        );
      const serials = await tx.serialNumber.findMany({
        where: {
          variantId: a.variantId,
          status: "IN_STOCK",
          lotId: { in: consumed.map((l) => l.lotId) },
        },
        orderBy: { createdAt: "asc" },
        take: a.quantity,
      });
      const serialTracked = await tx.serialNumber.count({
        where: { variantId: a.variantId, lot: { warehouseId: a.warehouseId } },
      });
      const variantPolicy = await tx.variant.findUnique({
        where: { id: a.variantId },
        select: { serialRequired: true, warrantyMonths: true },
      });
      if (
        (serialTracked || variantPolicy?.serialRequired) &&
        serials.length !== a.quantity
      )
        throw new BadRequestException("Không đủ serial tại kho xuất.");
      if (serials.length) {
        const soldAt = new Date();
        const warrantyUntil = variantPolicy?.warrantyMonths
          ? new Date(
              soldAt.getTime() +
                variantPolicy.warrantyMonths * 30 * 24 * 60 * 60 * 1000,
            )
          : null;
        await tx.serialNumber.updateMany({
          where: { id: { in: serials.map((s) => s.id) }, status: "IN_STOCK" },
          data: { status: "SOLD", orderId: order.id, soldAt, warrantyUntil },
        });
      }
      await tx.stockMovement.create({
        data: {
          code: `SALE-${a.id}`,
          type: "SALE",
          warehouseId: a.warehouseId,
          orderId: order.id,
          createdBy: "SYSTEM",
          status: "COMPLETED",
          completedAt: new Date(),
          notes: `Xuất đơn ${order.code}`,
          items: {
            create: [
              {
                variantId: a.variantId,
                quantity: a.quantity,
                notes: JSON.stringify(consumed),
              },
            ],
          },
        },
      });
      await tx.orderStockAllocation.update({
        where: { id: a.id },
        data: { status: "SHIPPED", lots: consumed },
      });
    }
  }

  async receiveReturn(
    tx: any,
    orderId: string,
    dto: {
      allocationId: string;
      quantity: number;
      disposition: "SELLABLE" | "DAMAGED";
      serials?: string[];
      note: string;
      idempotencyKey: string;
    },
    actorId: string,
  ) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`stock-return:${dto.idempotencyKey}`}, 0))::text`;
    const prior = await tx.stockReturnReceipt.findUnique({
      where: { idempotencyKey: dto.idempotencyKey },
    });
    if (prior) {
      if (
        prior.allocationId !== dto.allocationId ||
        prior.quantity !== dto.quantity ||
        prior.disposition !== dto.disposition
      )
        throw new ConflictException("Khóa nhận trả đã dùng cho nội dung khác");
      return prior;
    }
    const a = await tx.orderStockAllocation.findUnique({
      where: { id: dto.allocationId },
    });
    if (!a || a.orderId !== orderId || a.status !== "SHIPPED")
      throw new BadRequestException("Phân bổ chưa xuất hoặc không thuộc đơn");
    if (
      !Number.isInteger(dto.quantity) ||
      dto.quantity <= 0 ||
      dto.quantity > a.quantity - a.returnedQuantity
    )
      throw new BadRequestException("Số lượng trả vượt số đã xuất còn lại");
    await this.lockVariants(tx, [a]);
    const sold = await tx.serialNumber.findMany({
      where: {
        orderId,
        variantId: a.variantId,
        status: "SOLD",
        lot: { warehouseId: a.warehouseId },
      },
    });
    const serials = [...new Set(dto.serials || [])];
    if (
      sold.length &&
      (serials.length !== dto.quantity ||
        serials.some((serial) => !sold.some((s) => s.serial === serial)))
    )
      throw new BadRequestException("Cần quét đủ serial đã giao tại kho này");
    if (!sold.length && serials.length)
      throw new BadRequestException("Serial không thuộc hàng đã giao");
    const receipt = await tx.stockReturnReceipt.create({
      data: { ...dto, serials, createdBy: actorId },
    });
    if (serials.length)
      await tx.serialNumber.updateMany({
        where: { serial: { in: serials }, orderId },
        data: {
          status: dto.disposition === "SELLABLE" ? "IN_STOCK" : "DEFECTIVE",
          orderId: dto.disposition === "SELLABLE" ? null : orderId,
        },
      });
    if (dto.disposition === "SELLABLE") {
      const sourceIds = Array.isArray(a.lots)
        ? a.lots.map((l: any) => l.lotId)
        : [];
      const sourceLots = await tx.lot.findMany({
        where: { id: { in: sourceIds } },
        orderBy: { expiryDate: { sort: "asc", nulls: "last" } },
      });
      const expiryDate =
        sourceLots.find((l) => l.expiryDate)?.expiryDate || null;
      if (expiryDate && expiryDate <= new Date())
        throw new BadRequestException(
          "Hàng từ lô đã hết hạn không được nhập lại tồn bán",
        );
      const returnLot = await tx.lot.create({
        data: {
          code: `RETURN-${receipt.id}`,
          variantId: a.variantId,
          warehouseId: a.warehouseId,
          quantity: dto.quantity,
          initialQty: dto.quantity,
          expiryDate,
          notes: dto.note,
        },
      });
      if (serials.length)
        await tx.serialNumber.updateMany({
          where: { serial: { in: serials } },
          data: { lotId: returnLot.id },
        });
      await tx.warehouseInventory.update({
        where: {
          warehouseId_variantId: {
            warehouseId: a.warehouseId,
            variantId: a.variantId,
          },
        },
        data: { quantity: { increment: dto.quantity } },
      });
      await tx.variant.update({
        where: { id: a.variantId },
        data: { stock: { increment: dto.quantity } },
      });
      await tx.stockMovement.create({
        data: {
          code: `RETURN-${receipt.id}`,
          type: "RETURN",
          warehouseId: a.warehouseId,
          orderId,
          createdBy: actorId,
          notes: dto.note,
          status: "COMPLETED",
          completedAt: new Date(),
          items: {
            create: [
              {
                variantId: a.variantId,
                quantity: dto.quantity,
                lotId: returnLot.id,
              },
            ],
          },
        },
      });
    }
    await tx.orderStockAllocation.update({
      where: { id: a.id },
      data: { returnedQuantity: { increment: dto.quantity } },
    });
    return receipt;
  }
}
