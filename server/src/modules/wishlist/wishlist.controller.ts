import {
  Body,
  Controller,
  Delete,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { WishlistService } from "./wishlist.service";
import { JwtAuthGuard } from "src/guards/jwt-auth.guard";

@ApiTags("wishlist")
@ApiBearerAuth("JWT-auth")
@Controller("wishlist")
@UseGuards(JwtAuthGuard)
export class WishlistController {
  constructor(private readonly wishlistService: WishlistService) {}

  @Get()
  async list(@Req() req: any) {
    const items = await this.wishlistService.list(req.user.userId);
    return { success: true, data: items };
  }

  @Post()
  async add(@Body() body: { productId: string }, @Req() req: any) {
    const item = await this.wishlistService.add(
      req.user.userId,
      body.productId,
    );
    return { success: true, data: item };
  }

  @Delete()
  async remove(@Query("productId") productId: string, @Req() req: any) {
    const result = await this.wishlistService.remove(
      req.user.userId,
      productId,
    );
    return { success: true, data: result };
  }
}
