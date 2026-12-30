import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { CreateCartDto } from "./dto/create-cart.dto";
import { UpdateCartDto } from "./dto/update-cart.dto";
import { PrismaService } from "src/prismaClient/prisma.service";
import { formatPrice, isSaleActive } from "src/utils/price.util";
import {
  getActiveFlashSalePrices,
  getFlashAwareUnitPrice,
} from "src/utils/flash-sale-pricing";

@Injectable()
export class CartService {
  constructor(private prisma: PrismaService) {}

  async getCartByUserId(userId: string) {
    try {
      // Tìm cart của user
      let cart = await this.prisma.cart.findFirst({
        where: { userId },
        include: {
          items: {
            include: {
              variant: {
                include: {
                  product: {
                    include: {
                      images: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

      // Nếu chưa có cart, tạo mới
      if (!cart) {
        cart = await this.prisma.cart.create({
          data: {
            userId,
          },
          include: {
            items: {
              include: {
                variant: {
                  include: {
                    product: {
                      include: {
                        images: true,
                      },
                    },
                  },
                },
              },
            },
          },
        });
      }

      // Enrich price with active Flash Sale so cart/checkout use the same
      // display and pricing source as order creation.
      const flashMap = await getActiveFlashSalePrices(
        this.prisma,
        cart.items.map((i) => i.variantId),
      );
      return {
        ...cart,
        items: cart.items.map((item) => {
          const flash = flashMap.get(item.variantId);
          const unit = getFlashAwareUnitPrice(item.variant as any, flash);
          const basePrice = Number(item.variant.price);
          const regularActive = isSaleActive(item.variant as any);
          const isDiscounted = unit.price < basePrice;
          const flashWins = !!flash && unit.flashSaleItemId === flash.itemId;
          let salePrice: number | null = isDiscounted ? unit.price : null;
          let saleStartDate: any = item.variant.saleStartDate;
          let saleEndDate: any = item.variant.saleEndDate;
          if (flashWins) {
            saleStartDate = null;
            saleEndDate = flash!.endTime;
          } else if (!regularActive && !isDiscounted) {
            salePrice = null;
          }
          return {
            ...item,
            flashSale: flashWins
              ? {
                  itemId: flash!.itemId,
                  salePrice: flash!.salePrice,
                  endTime: flash!.endTime,
                }
              : null,
            variant: {
              ...item.variant,
              price: formatPrice(item.variant.price),
              salePrice:
                salePrice == null ? null : formatPrice(BigInt(salePrice)),
              saleStartDate,
              saleEndDate,
            },
          };
        }),
      };
    } catch (error) {
      console.error("Error getting cart:", error);
      throw new Error("Failed to get cart");
    }
  }

  async addItemToCart(userId: string, variantId: string, quantity: number = 1) {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { role: true },
      });
      if (user && ["SHIPPER", "SUPPLIER"].includes(String(user.role))) {
        throw new ForbiddenException(
          "Tài khoản Shipper/Nhà cung cấp không được phép mua hàng",
        );
      }

      // Tìm hoặc tạo cart
      let cart = await this.prisma.cart.findFirst({
        where: { userId },
      });

      if (!cart) {
        cart = await this.prisma.cart.create({
          data: { userId },
        });
      }

      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Cart" WHERE "id" = ${cart.id} FOR UPDATE`;
        // Kiểm tra item đã có trong cart chưa
        const existingItem = await tx.cartItem.findFirst({
          where: {
            cartId: cart.id,
            variantId,
          },
        });

        if (existingItem) {
          // Cập nhật số lượng
          return await tx.cartItem.update({
            where: { id: existingItem.id },
            data: {
              quantity: existingItem.quantity + quantity,
            },
          });
        } else {
          // Thêm item mới
          return await tx.cartItem.create({
            data: {
              cartId: cart.id,
              variantId,
              quantity,
            },
          });
        }
      });
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      console.error("Error adding item to cart:", error);
      throw new Error("Failed to add item to cart");
    }
  }

  async updateCartItem(
    itemId: string,
    updateQuantity: UpdateCartDto,
    userId: string,
  ) {
    return this.mutateItem(itemId, userId, (tx) =>
      tx.cartItem.update({
        where: { id: itemId },
        data: { quantity: updateQuantity.quantity },
      }),
    );
  }

  private async mutateItem(
    itemId: string,
    userId: string,
    action: (tx: any) => Promise<any>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.cartItem.findUnique({
        where: { id: itemId },
        include: { cart: true },
      });
      if (!item) throw new NotFoundException("Không có sản phẩm trong giỏ");
      if (!userId || item.cart.userId !== userId)
        throw new ForbiddenException("Không có quyền truy cập giỏ này");
      await tx.$queryRaw`SELECT "id" FROM "Cart" WHERE "id" = ${item.cartId} FOR UPDATE`;
      return action(tx);
    });
  }

  async removeCartItem(itemId: string, userId: string) {
    return this.removeItemFromCart(itemId, userId);
  }
  async removeItemFromCart(itemId: string, userId: string) {
    return this.mutateItem(itemId, userId, (tx) =>
      tx.cartItem.delete({ where: { id: itemId } }),
    );
  }
}
