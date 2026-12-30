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
import { CompareService } from "./compare.service";
import { JwtAuthGuard } from "src/guards/jwt-auth.guard";

@ApiTags("compare")
@ApiBearerAuth("JWT-auth")
@Controller("compare")
@UseGuards(JwtAuthGuard)
export class CompareController {
  constructor(private readonly compareService: CompareService) {}

  @Get()
  async list(@Req() req: any) {
    const items = await this.compareService.list(req.user.userId);
    return { success: true, data: items };
  }

  @Post()
  async add(@Body() body: { productId: string }, @Req() req: any) {
    const item = await this.compareService.add(
      req.user.userId,
      body.productId,
    );
    return { success: true, data: item };
  }

  @Delete()
  async remove(@Query("productId") productId: string, @Req() req: any) {
    const result = await this.compareService.remove(
      req.user.userId,
      productId,
    );
    return { success: true, data: result };
  }
}
