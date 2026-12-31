import type { Variant } from "@/interfaces/product";
import { getAvailableStock } from "@/lib/stock";

/**
 * Các key kỹ thuật trong attributes (crawler/meta), không phải tùy chọn
 * biến thể để hiển thị.
 */
export const INTERNAL_ATTR_KEYS = new Set([
  "specs",
  "specsTable",
  "rating",
  "reviewCount",
  "source",
  "sourceUrl",
  "sourceCategory",
  "stockStatus",
  "gift",
]);

const COLOR_ATTR_KEYS = new Set([
  "color",
  "colors",
  "colour",
  "mau",
  "mausac",
  "mau_sac",
]);

const ATTR_LABEL_VI: Record<string, string> = {
  color: "Màu sắc",
  colors: "Màu sắc",
  ram: "RAM",
  rom: "Bộ nhớ trong",
  storage: "Dung lượng",
  cpu: "CPU",
  size: "Kích thước",
  screen: "Kích thước màn hình",
  pin: "Pin",
  battery: "Pin",
  camera: "Camera",
};

/** Việt hóa tên key attribute tiếng Anh thường gặp. */
export function prettyVariantKey(key: string): string {
  return ATTR_LABEL_VI[key.toLowerCase()] ?? key;
}

/** Màu gần đúng theo tên khi dữ liệu crawl không trả mã hex. */
const COLOR_HEX_FALLBACK: Record<string, string> = {
  "vang citrus": "#E3D34D",
  bac: "#C7CACE",
  "hong phot": "#F2B2B0",
  "xanh indigo": "#4A568F",
  "xanh duong": "#4C7BD9",
  "xanh la": "#5A9A6E",
  "xanh bac ha": "#7ED1C1",
  vang: "#E3C84B",
  hong: "#F2B2B0",
  xanh: "#4C7BD9",
  den: "#1F2937",
  trang: "#F8FAFC",
  xam: "#9CA3AF",
  tim: "#8B5CF6",
  do: "#DC2626",
  cam: "#F97316",
  nau: "#8B5A2B",
  be: "#D6C3A5",
  silver: "#C7CACE",
  gold: "#D4AF37",
  pink: "#F2B2B0",
  blue: "#4C7BD9",
  green: "#5A9A6E",
  mint: "#7ED1C1",
  black: "#1F2937",
  white: "#F8FAFC",
  gray: "#9CA3AF",
  grey: "#9CA3AF",
  purple: "#8B5CF6",
  red: "#DC2626",
  orange: "#F97316",
  brown: "#8B5A2B",
  beige: "#D6C3A5",
  yellow: "#E3C84B",
  indigo: "#4A568F",
};

const stripDiacritics = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .trim();

type VariantColor = { hex?: string; name?: string; imageUrl?: string };

function getColors(v: Variant): VariantColor[] {
  return Array.isArray(v.colors) ? (v.colors as VariantColor[]) : [];
}

export function getVariantColorName(v: Variant | null | undefined): string | null {
  if (!v) return null;
  const name = getColors(v)[0]?.name?.trim();
  if (name) return name;
  const attrColor = (v.attributes as Record<string, unknown> | undefined)?.color;
  if (typeof attrColor === "string" && attrColor.trim()) return attrColor.trim();
  return null;
}

export function getVariantColorHex(v: Variant | null | undefined): string | null {
  if (!v) return null;
  const hex = getColors(v)[0]?.hex?.trim();
  if (hex && /^#[0-9a-f]{3,8}$/i.test(hex)) return hex;
  const name = getVariantColorName(v);
  if (!name) return null;
  return COLOR_HEX_FALLBACK[stripDiacritics(name)] ?? null;
}

export interface VariantEffectivePrice {
  currentPrice: number;
  originalPrice: number | null;
  discountPercent: number | null;
}

export function getVariantEffectivePrice(v: Variant): VariantEffectivePrice {
  const price = Number(v.price);
  const saleRaw = Number(v.salePrice);
  const hasSale =
    v.salePrice != null && Number.isFinite(saleRaw) && saleRaw > 0 && saleRaw < price;
  const currentPrice = hasSale
    ? saleRaw
    : Number.isFinite(price)
      ? price
      : 0;
  const originalPrice = hasSale ? price : null;
  const discountPercent =
    v.discountPercent ||
    (originalPrice != null && originalPrice > currentPrice
      ? Math.round(((originalPrice - currentPrice) / originalPrice) * 100)
      : null);
  return { currentPrice, originalPrice, discountPercent };
}

/** Các key cấu hình khác nhau giữa các biến thể (dung lượng, RAM, CPU...). */
export function getSpecOptionKeys(variants: Variant[]): string[] {
  if (!variants.length) return [];
  const candidates: string[] = [];
  for (const v of variants) {
    const attrs = (v.attributes ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(attrs)) {
      const lower = key.toLowerCase();
      if (
        !INTERNAL_ATTR_KEYS.has(key) &&
        !COLOR_ATTR_KEYS.has(lower) &&
        !candidates.includes(key)
      ) {
        candidates.push(key);
      }
    }
  }
  const valOf = (v: Variant, key: string) => {
    const value = (v.attributes as Record<string, unknown> | undefined)?.[key];
    return value == null ? "" : String(value).trim();
  };
  return candidates.filter((key) => {
    const values = new Set(variants.map((v) => valOf(v, key)).filter(Boolean));
    return values.size > 1;
  });
}

export function getVariantSpecValues(
  v: Variant,
  specKeys: string[],
): Record<string, string> {
  const attrs = (v.attributes ?? {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of specKeys) {
    const value = attrs[key];
    out[key] = value == null ? "" : String(value).trim();
  }
  return out;
}

export function getVariantOptionLabel(v: Variant, specKeys: string[]): string {
  const attrs = (v.attributes ?? {}) as Record<string, unknown>;
  const parts = specKeys
    .map((key) => {
      const value = attrs[key];
      return value == null ? "" : String(value).trim();
    })
    .filter(Boolean);
  const color = getVariantColorName(v);
  if (color) parts.push(color);
  if (parts.length > 0) return parts.join(" / ");
  return v.sku || "Phiên bản";
}

export interface DisplayVariantOption {
  key: string;
  label: string;
  variant: Variant;
  rawIndex: number;
  firstIndex: number;
  specValues: Record<string, string>;
  colorName: string | null;
  colorHex: string | null;
  availableStock: number;
  currentPrice: number;
  originalPrice: number | null;
  discountPercent: number | null;
  outOfStock: boolean;
}

function isDmclSku(v: Variant): boolean {
  return /^DMCL-/i.test(v.sku || "");
}

/** So sánh chất lượng đại diện của một nhóm biến thể trùng cấu hình + màu. */
function compareOptionQuality(
  a: DisplayVariantOption,
  b: DisplayVariantOption,
): number {
  const aInStock = a.availableStock > 0 ? 0 : 1;
  const bInStock = b.availableStock > 0 ? 0 : 1;
  if (aInStock !== bInStock) return aInStock - bInStock;
  if (a.currentPrice !== b.currentPrice) return a.currentPrice - b.currentPrice;
  const aDmcl = isDmclSku(a.variant) ? 1 : 0;
  const bDmcl = isDmclSku(b.variant) ? 1 : 0;
  if (aDmcl !== bDmcl) return aDmcl - bDmcl;
  if (a.availableStock !== b.availableStock) return b.availableStock - a.availableStock;
  return a.rawIndex - b.rawIndex;
}

/**
 * Gộp các biến thể trùng cấu hình + màu (thường do gộp dữ liệu từ nhiều sàn).
 * Mỗi nhóm chỉ giữ một đại diện tốt nhất: còn hàng → giá thấp → SKU chính hãng.
 */
export function buildDisplayVariantOptions(
  variants: Variant[],
): DisplayVariantOption[] {
  if (!variants.length) return [];
  const specKeys = getSpecOptionKeys(variants);
  const groups = new Map<string, DisplayVariantOption>();

  variants.forEach((variant, rawIndex) => {
    const label = getVariantOptionLabel(variant, specKeys);
    const key = label.trim().toLowerCase();
    const specValues = getVariantSpecValues(variant, specKeys);
    const effective = getVariantEffectivePrice(variant);
    const availableStock = getAvailableStock(variant);
    const option: DisplayVariantOption = {
      key,
      label,
      variant,
      rawIndex,
      firstIndex: rawIndex,
      specValues,
      colorName: getVariantColorName(variant),
      colorHex: getVariantColorHex(variant),
      availableStock,
      ...effective,
      outOfStock: availableStock <= 0,
    };
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, option);
      return;
    }
    const firstIndex = Math.min(existing.firstIndex, rawIndex);
    if (compareOptionQuality(option, existing) < 0) {
      option.firstIndex = firstIndex;
      groups.set(key, option);
    } else {
      existing.firstIndex = firstIndex;
    }
  });

  return Array.from(groups.values()).sort((a, b) => {
    for (const key of specKeys) {
      const cmp = (a.specValues[key] || "").localeCompare(
        b.specValues[key] || "",
        "vi",
        { numeric: true, sensitivity: "base" },
      );
      if (cmp !== 0) return cmp;
    }
    return a.firstIndex - b.firstIndex;
  });
}

/** Chọn biến thể mặc định: ưu tiên còn hàng, giá thấp nhất (khớp giá "Từ ..." trên card). */
export function pickBestVariantOption(
  options: DisplayVariantOption[],
): DisplayVariantOption | null {
  if (!options.length) return null;
  return [...options].sort(compareOptionQuality)[0];
}

export function pickDefaultVariant(variants: Variant[]): Variant | null {
  const options = buildDisplayVariantOptions(variants);
  return pickBestVariantOption(options)?.variant ?? variants[0] ?? null;
}

/** Giá thấp nhất đang bán của sản phẩm (khớp nhãn "Từ ..." trên ProductCard). */
export function getProductMinPrice(product: {
  variants?: Variant[];
  price?: number | string | null;
}): number {
  const prices = (product.variants ?? [])
    .map((v) => getVariantEffectivePrice(v).currentPrice)
    .filter((price) => Number.isFinite(price) && price > 0);
  if (prices.length) return Math.min(...prices);
  const fallback = Number(product.price);
  return Number.isFinite(fallback) && fallback > 0 ? fallback : 0;
}
