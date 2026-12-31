"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { ZoomIn, Package, Loader2 } from "lucide-react";
import { handleImageError } from "@/lib/imageUtils";

interface ProductImage {
  id?: string;
  url: string;
  alt?: string | null;
  isPrimary?: boolean;
  displayOrder?: number;
  /** Biến thể (màu/cấu hình) sở hữu ảnh. Rỗng = ảnh chung cho mọi biến thể. */
  variantId?: string | null;
}

interface ProductGalleryProps {
  images?: ProductImage[];
  /** Ảnh minh hoạ trong bài mô tả — không đưa vào gallery sản phẩm. */
  descriptionImages?: string[];
  productName: string;
  /** % giảm giá của biến thể đang chọn - hiện badge góc trái ảnh chính */
  discountPercent?: number | null;
  /** Biến thể đang chọn - ưu tiên ảnh của biến thể này lên đầu gallery */
  variantId?: string | null;
}

export const ProductGallery = ({ images = [], descriptionImages = [], productName, discountPercent, variantId }: ProductGalleryProps) => {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);

  /**
   * Sắp xếp ảnh: ảnh của biến thể đang chọn LUÔN lên trước, ảnh chung xếp sau.
   *
   * Lỗi cũ: gộp hai nhóm rồi sort chung theo isPrimary/displayOrder, nên ảnh
   * chung (bảng thông số, ảnh màu khác nhưng chưa gắn variantId) có
   * displayOrder nhỏ sẽ nhảy lên vị trí 0 và đè ảnh của màu đang chọn. Ví dụ
   * Dyson HD16: ảnh Ceramic Pink displayOrder=15 (variantId null) luôn đè ảnh
   * Amber silk (từ 16) dù khách đang chọn Amber silk.
   */
  /**
   * Sắp xếp ảnh: ảnh của biến thể đang chọn LUÔN lên trước, ảnh chung xếp sau.
   *
   * Chỉ lấy ảnh SẢN PHẨM, loại ảnh minh hoạ thật sự nằm trong descriptionImages.
   * Trước đây code lọc cứng displayOrder < 1000, nhưng dữ liệu nhập/gộp sản
   * phẩm có ảnh gallery hợp lệ với displayOrder >= 1000 (6504 ảnh, 92 sản phẩm
   * chỉ có ảnh >= 1000) nên gallery bị trống dù sản phẩm có ảnh.
   */
  const productImages = useMemo(() => {
    const descUrls = new Set(descriptionImages.filter(Boolean));
    return images.filter((i) => !descUrls.has(i.url));
  }, [images, descriptionImages]);

  const validImages = useMemo(() => {
    const byOrder = (a: ProductImage, b: ProductImage) => {
      if (!!a.isPrimary !== !!b.isPrimary) return a.isPrimary ? -1 : 1;
      return (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
    };
    const forVariant = productImages
      .filter((i) => variantId && i.variantId === variantId)
      .sort(byOrder);
    const shared = productImages.filter((i) => !i.variantId).sort(byOrder);
    // Nếu biến thể đang chọn không có ảnh riêng và cũng không có ảnh chung,
    // fallback về ảnh sản phẩm (ưu tiên ảnh chính) thay vì để trống gallery.
    // Một số sản phẩm gộp biến thể bị thiếu/gán lệch variantId ảnh.
    if (!forVariant.length && !shared.length) {
      return [...productImages].sort(byOrder);
    }
    return [...forVariant, ...shared];
  }, [productImages, variantId]);

  // Chuyển màu thì ảnh đầu cũng đổi, reset về ảnh đầu của màu mới.
  useEffect(() => {
    setSelectedIndex(0);
  }, [variantId]);

  const currentImage = validImages[selectedIndex] || validImages[0];
  const currentImageUrl = currentImage?.url;
  // So theo URL thay vì reset bằng effect: ảnh cache có thể bắn onLoad trước
  // effect và nếu reset kiểu đó ảnh sẽ bị kẹt ở trạng thái loading.
  const imageLoaded = !currentImageUrl || loadedUrl === currentImageUrl;

  return (
    <div className="flex flex-col gap-4 items-start w-full">
      {/* Main Large Image Container */}
      <div className="relative flex-1 w-full aspect-square bg-card border border-border rounded-2xl overflow-hidden shadow-sm flex items-center justify-center p-6 group">
        {/* Badge giảm giá + trả góp góc trái trên ảnh chính */}
        <div className="absolute top-4 left-4 z-10 flex flex-col items-start gap-1.5">
          {discountPercent != null && discountPercent > 0 && (
            <span className="rounded-md bg-[#fc4c00] px-2 py-1 text-xs font-black text-white shadow-sm">
              -{discountPercent}%
            </span>
          )}
          <span className="rounded-md bg-orange-50 px-2 py-1 text-[11px] font-semibold text-[#c53b00] border border-orange-200">
            Trả góp 0%
          </span>
        </div>
        {currentImage?.url ? (
          <div className="relative w-full h-full flex items-center justify-center">
            {!imageLoaded && (
              <div
                className="absolute inset-0 z-[1] flex items-center justify-center"
                aria-label="Đang tải hình ảnh sản phẩm"
                role="status"
              >
                <div className="absolute inset-0 animate-pulse rounded-xl bg-muted" />
                <Loader2 className="relative h-7 w-7 animate-spin text-muted-foreground" />
              </div>
            )}
            <Image
              key={currentImage.url}
              src={currentImage.url}
              alt={currentImage.alt || productName}
              fill
              priority
              sizes="(min-width: 1024px) 500px, 100vw"
              className={`object-contain transition-all duration-500 group-hover:scale-105 ${
                imageLoaded ? "opacity-100" : "opacity-0"
              }`}
              onLoad={() => setLoadedUrl(currentImage.url)}
              onError={(event) => {
                handleImageError(event);
                setLoadedUrl(currentImage.url);
              }}
            />
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center text-muted-foreground">
            <Package className="h-20 w-20 stroke-1 mb-2" />
            <span className="text-sm">Chưa có hình ảnh</span>
          </div>
        )}

        {/* Nút Zoom In góc trên bên phải */}
        <button
          className="absolute top-4 right-4 w-9 h-9 rounded-full bg-background/80 hover:bg-background border border-border text-foreground flex items-center justify-center shadow-sm opacity-80 hover:opacity-100 transition-opacity backdrop-blur-sm cursor-pointer"
          title="Phóng to ảnh"
          onClick={() => {
            if (currentImage?.url) {
              window.open(currentImage.url, "_blank");
            }
          }}
        >
          <ZoomIn className="w-4 h-4" />
        </button>
      </div>

      {/* Dải thumbnails ngang bên dưới ảnh chính */}
      {validImages.length > 1 && (
        <div className="flex gap-2.5 overflow-x-auto w-full pb-1">
          {validImages.map((img, idx) => {
            const isSelected = selectedIndex === idx;
            return (
              <button
                key={img.id || idx}
                onClick={() => setSelectedIndex(idx)}
                className={`relative w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden border-2 transition-all shrink-0 bg-muted/40 cursor-pointer ${
                  isSelected
                    ? "border-primary shadow-sm ring-2 ring-primary/20"
                    : "border-border hover:border-muted-foreground/40 opacity-70 hover:opacity-100"
                }`}
              >
                <Image
                  src={img.url}
                  alt={img.alt || `${productName} - thumbnail ${idx + 1}`}
                  fill
                  sizes="80px"
                  className="object-contain p-1"
                  onError={handleImageError}
                />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
