'use client';

import { useState } from 'react';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { useCompareStore } from '@/store/compareStore';
import { Scale, X, ShoppingCart, Check, Minus, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import Image from 'next/image';
import { toast } from 'sonner';
import { formatPrice, getErrorMessage } from '@/lib/utils';
import { useAuthStore } from '@/store/authStore';
import { useCartStore } from '@/store/cartStore';
import { addToCart } from '@/lib/cartApi';
import {
  buildDisplayVariantOptions,
  getProductMinPrice,
  getVariantEffectivePrice,
  pickDefaultVariant,
} from '@/lib/variantUtils';

export default function ComparePage() {
  const compare = useCompareStore();
  const { user } = useAuthStore();
  const cartStore = useCartStore();
  // Store lưu { id, product }; chuẩn hóa về mảng Product, tương thích data cũ dạng phẳng.
  const products = compare.items
    .filter(Boolean)
    .map((item: any) => (item?.product ?? item))
    .filter(Boolean);

  const handleAddToCart = async (product: any) => {
    const variant = pickDefaultVariant(product.variants ?? []);
    const variantId = variant?.id;
    if (!variantId) {
      toast.error("Sản phẩm chưa có biến thể để thêm vào giỏ");
      return;
    }
    if (!user?.id) {
      toast.error("Bạn cần đăng nhập để thêm sản phẩm vào giỏ hàng");
      return;
    }
    try {
      await addToCart(user.id, variantId, 1);
      cartStore.addItem({
        id: parseInt(variantId) || 1,
        name: product.name,
        price: variant
          ? getVariantEffectivePrice(variant).currentPrice
          : getProductMinPrice(product),
        quantity: 1,
        imageUrl: product.images?.[0]?.url || product.imageUrl || "",
      });
      toast.success("Đã thêm sản phẩm vào giỏ hàng");
    } catch (err: any) {
      toast.error(getErrorMessage(err, "Có lỗi xảy ra khi thêm sản phẩm vào giỏ hàng"));
    }
  };

  return (
    <div className="min-h-screen bg-white dark:bg-gray-950">
      <Header />
      <main className="pt-[100px] md:pt-[120px] py-12">
        <div className="max-w-7xl mx-auto px-4">
          {/* Header */}
          <div className="mb-8">
            <h1 className="text-4xl font-bold text-slate-900 dark:text-white mb-3 flex items-center gap-3">
              <Scale className="w-10 h-10 text-indigo-600 dark:text-indigo-400" />
              So sánh sản phẩm
            </h1>
            <p className="text-slate-600 dark:text-gray-400">
              {compare.hasHydrated
                ? `Bạn đang so sánh ${products.length} sản phẩm (tối đa 4)`
                : "Đang tải danh sách so sánh..."}
            </p>
          </div>

          {!compare.hasHydrated ? (
            <div className="flex flex-col items-center justify-center gap-3 py-20 text-muted-foreground">
              <Loader2 className="h-7 w-7 animate-spin text-primary" />
              <p className="text-sm font-medium">Đang tải danh sách so sánh...</p>
            </div>
          ) : products.length === 0 ? (
            /* Empty State */
            <div className="text-center py-20">
              <div className="w-24 h-24 bg-slate-100 dark:bg-gray-800 rounded-full flex items-center justify-center mx-auto mb-6">
                <Scale className="w-12 h-12 text-slate-400 dark:text-gray-500" />
              </div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-3">
                Chưa có sản phẩm để so sánh
              </h2>
              <p className="text-slate-600 dark:text-gray-400 mb-6">
                Thêm sản phẩm vào danh sách so sánh để xem chi tiết và đưa ra quyết định mua hàng tốt nhất
              </p>
              <Link href="/products">
                <Button className="bg-[#ff4d00] text-white hover:bg-[#d94100]">
                  <ShoppingCart className="w-4 h-4 mr-2" />
                  Khám phá sản phẩm
                </Button>
              </Link>
            </div>
          ) : (
            <>
              {/* Clear All Button */}
              <div className="flex justify-end mb-6">
                <Button
                  variant="outline"
                  onClick={() => compare.clear()}
                  className="text-red-600 border-red-200 hover:bg-red-50 dark:border-red-900 dark:hover:bg-red-950/50"
                >
                  Xóa tất cả
                </Button>
              </div>

              {/* Comparison Table */}
              <div className="bg-white dark:bg-gray-900 rounded-2xl border border-slate-200 dark:border-gray-800 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-gray-800">
                        <th className="text-left p-6 font-bold text-slate-900 dark:text-white sticky left-0 bg-slate-50 dark:bg-gray-800 z-10">
                          Tiêu chí
                        </th>
                        {products.map((product: any) => (
                          <th key={product.id} className="p-6 min-w-[250px]">
                            <div className="relative">
                              <button
                                onClick={() => compare.remove(product.id)}
                                className="absolute -top-2 -right-2 w-8 h-8 bg-red-500 rounded-full flex items-center justify-center text-white hover:bg-red-600 transition-colors"
                              >
                                <X className="w-4 h-4" />
                              </button>
                              <div className="aspect-square bg-slate-100 dark:bg-gray-800 rounded-lg overflow-hidden mb-3">
                                {(product.imageUrl ||
                                  product.images?.find((img: any) => img.isPrimary)?.url ||
                                  product.images?.[0]?.url) ? (
                                  <img
                                    src={
                                      product.imageUrl ||
                                      product.images?.find((img: any) => img.isPrimary)?.url ||
                                      product.images?.[0]?.url
                                    }
                                    alt={product.name}
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  <div className="w-full h-full flex items-center justify-center text-slate-400 dark:text-gray-500">
                                    No Image
                                  </div>
                                )}
                              </div>
                              <h3 className="font-bold text-slate-900 dark:text-white text-sm line-clamp-2">
                                {product.name}
                              </h3>
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {/* Price */}
                      <tr className="border-t border-slate-200 dark:border-gray-700">
                        <td className="p-6 font-medium text-slate-900 dark:text-white sticky left-0 bg-white dark:bg-gray-900">
                          Giá
                        </td>
                        {products.map((product: any) => (
                          <td key={product.id} className="p-6 text-center">
                            <div className="text-xl font-bold text-indigo-600 dark:text-indigo-400">
                              {(() => {
                                const minPrice = getProductMinPrice(product);
                                return minPrice > 0 ? formatPrice(minPrice) : 'Liên hệ';
                              })()}
                            </div>
                          </td>
                        ))}
                      </tr>

                      {/* Category */}
                      <tr className="border-t border-slate-200 dark:border-gray-700 bg-slate-50 dark:bg-gray-800/50">
                        <td className="p-6 font-medium text-slate-900 dark:text-white sticky left-0 bg-slate-50 dark:bg-gray-800/50">
                          Danh mục
                        </td>
                        {products.map((product: any) => (
                          <td key={product.id} className="p-6 text-center text-slate-600 dark:text-gray-400">
                            {product.category?.name || '-'}
                          </td>
                        ))}
                      </tr>

                      {/* Stock Status */}
                      <tr className="border-t border-slate-200 dark:border-gray-700">
                        <td className="p-6 font-medium text-slate-900 dark:text-white sticky left-0 bg-white dark:bg-gray-900">
                          Tình trạng
                        </td>
                        {products.map((product: any) => {
                          const totalStock = product.variants?.reduce(
                            (sum: number, v: { stock?: number } | null | undefined) => sum + (v?.stock || 0),
                            0
                          ) || 0;
                          return (
                            <td key={product.id} className="p-6 text-center">
                              {totalStock > 0 ? (
                                <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400 font-medium">
                                  <Check className="w-4 h-4" />
                                  Còn hàng
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
                                  <Minus className="w-4 h-4" />
                                  Hết hàng
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>

                      {/* Variants */}
                      <tr className="border-t border-slate-200 dark:border-gray-700 bg-slate-50 dark:bg-gray-800/50">
                        <td className="p-6 font-medium text-slate-900 dark:text-white sticky left-0 bg-slate-50 dark:bg-gray-800/50">
                          Biến thể
                        </td>
                        {products.map((product: any) => (
                          <td key={product.id} className="p-6 text-center text-slate-600 dark:text-gray-400">
                            {buildDisplayVariantOptions(product.variants ?? []).length || 0} biến thể
                          </td>
                        ))}
                      </tr>

                      {/* Description */}
                      <tr className="border-t border-slate-200 dark:border-gray-700">
                        <td className="p-6 font-medium text-slate-900 dark:text-white sticky left-0 bg-white dark:bg-gray-900">
                          Mô tả
                        </td>
                        {products.map((product: any) => (
                          <td key={product.id} className="p-6 text-sm text-slate-600 dark:text-gray-400">
                            <div className="line-clamp-3">
                              {product.description || 'Chưa có mô tả'}
                            </div>
                          </td>
                        ))}
                      </tr>

                      {/* Action Buttons */}
                      <tr className="border-t border-slate-200 bg-slate-50">
                        <td className="p-6 font-medium text-slate-900 sticky left-0 bg-slate-50">
                          Thao tác
                        </td>
                        {products.map((product: any) => (
                          <td key={product.id} className="p-6">
                            <div className="flex flex-col gap-2">
                              <Link href={`/product/${product.id}`}>
                                <Button className="w-full">
                                  Xem chi tiết
                                </Button>
                              </Link>
                              <Button variant="outline" className="w-full" onClick={() => handleAddToCart(product)}>
                                <ShoppingCart className="w-4 h-4 mr-2" />
                                Thêm vào giỏ
                              </Button>
                            </div>
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </main>
      <Footer />
    </div>
  );
}
