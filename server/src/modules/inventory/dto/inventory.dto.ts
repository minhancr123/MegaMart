import {
  IsString,
  IsOptional,
  IsBoolean,
  IsInt,
  IsNumber,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";

export class RecordSupplierPaymentDto {
  @ApiProperty({ description: "Số tiền thanh toán NCC (VND)" })
  @IsInt()
  @Min(1)
  amount: number;

  @ApiProperty({ description: "Mã chứng từ/chuyển khoản" })
  @IsString()
  reference: string;

  @ApiPropertyOptional({ description: "Ghi chú" })
  @IsOptional()
  @IsString()
  note?: string;
}

// ============== WAREHOUSE DTOs ==============

export class CreateWarehouseDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  ghnDistrictId?: number;
  @IsOptional()
  @IsInt()
  @Min(1)
  ghnShopId?: number;
  @ApiProperty({ description: "Tên kho" })
  @IsString()
  name: string;

  @ApiProperty({ description: "Mã kho", example: "KHO-HCM" })
  @IsString()
  code: string;

  @ApiPropertyOptional({ description: "Địa chỉ kho" })
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional({ description: "Số điện thoại" })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional({ description: "Trạng thái hoạt động", default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateWarehouseDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  ghnDistrictId?: number;
  @IsOptional()
  @IsInt()
  @Min(1)
  ghnShopId?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

// ============== SUPPLIER DTOs ==============

export class CreateSupplierDto {
  @ApiProperty({ description: "Tên nhà cung cấp" })
  @IsString()
  name: string;

  @ApiProperty({ description: "Mã nhà cung cấp", example: "NCC-001" })
  @IsString()
  code: string;

  @ApiPropertyOptional({ description: "Email" })
  @IsOptional()
  @IsString()
  email?: string;

  @ApiPropertyOptional({ description: "Số điện thoại" })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional({ description: "Địa chỉ" })
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional({ description: "Tỉnh/Thành phố" })
  @IsOptional()
  @IsString()
  province?: string;

  @ApiPropertyOptional({ description: "Quận/Huyện" })
  @IsOptional()
  @IsString()
  district?: string;

  @ApiPropertyOptional({ description: "Phường/Xã" })
  @IsOptional()
  @IsString()
  ward?: string;

  @ApiPropertyOptional({ description: "Vĩ độ Google Maps" })
  @IsOptional()
  @IsNumber()
  lat?: number;

  @ApiPropertyOptional({ description: "Kinh độ Google Maps" })
  @IsOptional()
  @IsNumber()
  lng?: number;

  @ApiPropertyOptional({ description: "Mã số thuế" })
  @IsOptional()
  @IsString()
  taxCode?: string;

  @ApiPropertyOptional({ description: "Người liên hệ" })
  @IsOptional()
  @IsString()
  contactName?: string;

  @ApiPropertyOptional({ description: "Ghi chú" })
  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateSupplierDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  province?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  district?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  ward?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  lat?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  lng?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  taxCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contactName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

// ============== WAREHOUSE INVENTORY DTOs ==============

export class UpdateInventoryDto {
  @ApiProperty({ description: "Số lượng tồn" })
  @IsInt()
  @Min(0)
  quantity: number;

  @ApiPropertyOptional({ description: "Số lượng tối thiểu cảnh báo" })
  @IsOptional()
  @IsInt()
  @Min(0)
  minQuantity?: number;

  @ApiPropertyOptional({ description: "Số lượng tối đa" })
  @IsOptional()
  @IsInt()
  @Min(0)
  maxQuantity?: number;

  @ApiPropertyOptional({ description: "Vị trí trong kho", example: "A1-01" })
  @IsOptional()
  @IsString()
  location?: string;
}

export class QueryInventoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @ApiPropertyOptional({
    description: "Lọc theo 1 biến thể (card tồn kho trang sửa SP)",
  })
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiPropertyOptional({
    description: "Lọc theo 1 sản phẩm (mọi biến thể của nó)",
  })
  @IsOptional()
  @IsString()
  productId?: string;

  @ApiPropertyOptional({ description: "Lọc sản phẩm sắp hết" })
  @IsOptional()
  @IsBoolean()
  @Type(() => Boolean)
  lowStock?: boolean;

  @ApiPropertyOptional({ description: "Tìm theo SKU" })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  limit?: number = 20;
}
