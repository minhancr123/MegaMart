import { Body, Controller, Get, Param, Post, Req, UseGuards } from "@nestjs/common";
import { ApiTags, ApiBearerAuth } from "@nestjs/swagger";
import { CreateReviewDto } from "./dto/create-review.dto";
import { ReviewService } from "./review.service";
import { JwtAuthGuard } from "src/guards/jwt-auth.guard";

@ApiTags("reviews")
@Controller("reviews")
export class ReviewController {
  constructor(private readonly reviewService: ReviewService) {}

  @Post()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth("JWT-auth")
  async create(@Body() dto: CreateReviewDto, @Req() req: any) {
    const review = await this.reviewService.create(dto, req.user?.userId);
    return { success: true, data: review };
  }

  @Get("product/:productId")
  async list(@Param("productId") productId: string) {
    const data = await this.reviewService.listByProduct(productId);
    return { success: true, data };
  }
}
