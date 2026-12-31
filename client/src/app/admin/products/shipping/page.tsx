"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowLeft, RefreshCw, Save, Ruler } from "lucide-react";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { getErrorMessage } from "@/lib/utils";
import {
  bulkUpdateShippingDimensions,
  fetchShippingDimensionsAdmin,
  type ShippingDimItem,
} from "@/lib/adminOpsApi";

type Draft = {
  weightKg: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
};

const toDraft = (it: ShippingDimItem): Draft => ({
  weightKg: it.weightGrams ? String(it.weightGrams / 1000) : "",
  lengthCm: it.lengthCm ? String(it.lengthCm) : "",
  widthCm: it.widthCm ? String(it.widthCm) : "",
  heightCm: it.heightCm ? String(it.heightCm) : "",
});

const isComplete = (d: Draft) =>
  Number(d.weightKg) > 0 &&
  Number(d.lengthCm) > 0 &&
  Number(d.widthCm) > 0 &&
  Number(d.heightCm) > 0;

const isManual = (d: Draft) => {
  const w = Number(d.weightKg || 0) * 1000;
  const maxSide = Math.max(
    Number(d.lengthCm || 0),
    Number(d.widthCm || 0),
    Number(d.heightCm || 0),
  );
  return w > 20000 || maxSide > 150;
};

export default function AdminShippingDimensionsPage() {
  const [items, setItems] = useState<ShippingDimItem[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [categories, setCategories] = useState<
    Array<{ id: string; name: string; slug: string }>
  >([]);
  const [search, setSearch] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [missingOnly, setMissingOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [limit] = useState(30);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = async (opts?: { page?: number }) => {
    setLoading(true);
    try {
      const data = await fetchShippingDimensionsAdmin({
        search,
        categoryId: categoryId || undefined,
        missing: missingOnly,
        page: opts?.page ?? page,
        limit,
      });
      setItems(data.items);
      setCategories(data.categories || []);
      setTotal(data.total);
      setTotalPages(data.totalPages);
      setPage(data.page);
      const next: Record<string, Draft> = {};
      for (const it of data.items) next[it.id] = toDraft(it);
      setDrafts(next);
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được dữ liệu kích thước"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load({ page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, categoryId, missingOnly]);

  const setField = (id: string, key: keyof Draft, value: string) => {
    setDrafts((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || { weightKg: "", lengthCm: "", widthCm: "", heightCm: "" }), [key]: value },
    }));
  };

  const parseAndValidate = (id: string) => {
    const d = drafts[id];
    if (!d) throw new Error("Thiếu dữ liệu dòng");
    const weightGrams = Math.round(Number(d.weightKg) * 1000);
    const lengthCm = Number(d.lengthCm);
    const widthCm = Number(d.widthCm);
    const heightCm = Number(d.heightCm);
    if (
      !Number.isFinite(weightGrams) ||
      weightGrams <= 0 ||
      !Number.isInteger(weightGrams) ||
      weightGrams > 500000
    )
      throw new Error("Cân nặng (kg) không hợp lệ (0.001 - 500kg)");
    for (const [label, val] of [
      ["Dài", lengthCm],
      ["Rộng", widthCm],
      ["Cao", heightCm],
    ] as const) {
      if (!Number.isFinite(val) || val <= 0 || val > 400 || !Number.isInteger(val))
        throw new Error(`${label} (cm) phải là số nguyên 1 - 400`);
    }
    return { id, weightGrams, lengthCm, widthCm, heightCm };
  };

  const saveOne = async (id: string) => {
    try {
      setSavingId(id);
      const payload = parseAndValidate(id);
      setSaving(true);
      await bulkUpdateShippingDimensions([payload]);
      toast.success("Đã lưu cân nặng/kích thước");
      await load();
    } catch (e) {
      toast.error(getErrorMessage(e, "Không lưu được thông số"));
    } finally {
      setSavingId(null);
      setSaving(false);
    }
  };

  const changedIds = useMemo(
    () =>
      items
        .filter((it) => {
          const d = drafts[it.id];
          if (!d) return false;
          const orig = toDraft(it);
          return (
            d.weightKg !== orig.weightKg ||
            d.lengthCm !== orig.lengthCm ||
            d.widthCm !== orig.widthCm ||
            d.heightCm !== orig.heightCm
          );
        })
        .map((it) => it.id),
    [items, drafts],
  );

  const saveAllChanged = async () => {
    if (!changedIds.length) {
      toast.info("Không có thay đổi nào để lưu");
      return;
    }
    try {
      setSaving(true);
      const payload = changedIds.map((id) => parseAndValidate(id));
      await bulkUpdateShippingDimensions(payload);
      toast.success(`Đã lưu ${payload.length} variant`);
      await load();
    } catch (e) {
      toast.error(getErrorMessage(e, "Không lưu được thông số"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Cân nặng & kích thước vận chuyển"
        description={`Cập nhật thông số kiện hàng để tính cước GHN chính xác (${total.toLocaleString("vi-VN")} variant).`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/products">
              <Button variant="outline">
                <ArrowLeft className="mr-2 h-4 w-4" /> Sản phẩm
              </Button>
            </Link>
            <Button variant="outline" onClick={() => void load()} disabled={loading || saving}>
              <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              Tải lại
            </Button>
            <Button onClick={() => void saveAllChanged()} disabled={saving || loading || !changedIds.length}>
              <Save className="mr-2 h-4 w-4" />
              Lưu thay đổi ({changedIds.length})
            </Button>
          </div>
        }
      />

      <Card className="p-4 flex flex-wrap gap-3 items-center">
        <div className="relative flex-1 min-w-[220px]">
          <Input
            placeholder="Tìm tên sản phẩm hoặc SKU..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                setPage(1);
                void load({ page: 1 });
              }
            }}
          />
        </div>
        <select
          className="h-10 rounded-md border bg-background px-3 text-sm"
          value={categoryId}
          onChange={(e) => {
            setPage(1);
            setCategoryId(e.target.value);
          }}
        >
          <option value="">Tất cả danh mục</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={missingOnly}
            onChange={(e) => {
              setPage(1);
              setMissingOnly(e.target.checked);
            }}
          />
          Chỉ dòng thiếu thông số
        </label>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setPage(1);
            void load({ page: 1 });
          }}
          disabled={loading}
        >
          Lọc
        </Button>
      </Card>

      <Card className="p-0 overflow-x-auto">
        <table className="w-full min-w-[960px] text-sm">
          <thead>
            <tr className="border-b bg-muted/40 text-left text-muted-foreground">
              <th className="p-3">Sản phẩm / SKU</th>
              <th className="p-3">Danh mục</th>
              <th className="p-3 w-28">Cân nặng (kg)</th>
              <th className="p-3 w-24">Dài (cm)</th>
              <th className="p-3 w-24">Rộng (cm)</th>
              <th className="p-3 w-24">Cao (cm)</th>
              <th className="p-3">Luồng cước</th>
              <th className="p-3 text-right">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => {
              const d = drafts[it.id] || toDraft(it);
              const manual = isManual(d);
              return (
                <tr key={it.id} className="border-b align-middle">
                  <td className="p-3 max-w-[320px]">
                    <p className="font-semibold line-clamp-2">{it.product?.name}</p>
                    <p className="text-xs text-muted-foreground font-mono">{it.sku}</p>
                  </td>
                  <td className="p-3 text-xs">{it.product?.category?.name || "-"}</td>
                  {(
                    [
                      ["weightKg", "0.001", "Cân nặng"],
                      ["lengthCm", "1", "Dài"],
                      ["widthCm", "1", "Rộng"],
                      ["heightCm", "1", "Cao"],
                    ] as Array<[keyof Draft, string, string]>
                  ).map(([key, step, label]) => (
                    <td key={key} className="p-2">
                      <Input
                        aria-label={label}
                        type="number"
                        step={step}
                        min={0}
                        className="h-9"
                        value={d[key]}
                        onChange={(e) => setField(it.id, key, e.target.value)}
                      />
                    </td>
                  ))}
                  <td className="p-3">
                    {isComplete(d) ? (
                      <Badge variant={manual ? "warning" : "success"}>
                        {manual ? "Báo giá thủ công" : "GHN tự động"}
                      </Badge>
                    ) : (
                      <Badge variant="destructive">Thiếu thông số</Badge>
                    )}
                  </td>
                  <td className="p-3 text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void saveOne(it.id)}
                      disabled={saving || loading || savingId === it.id}
                    >
                      <Ruler className="mr-1.5 h-3.5 w-3.5" />
                      {savingId === it.id ? "Đang lưu..." : "Lưu"}
                    </Button>
                  </td>
                </tr>
              );
            })}
            {!items.length && !loading && (
              <tr>
                <td colSpan={8} className="p-8 text-center text-muted-foreground">
                  Không có variant phù hợp bộ lọc.
                </td>
              </tr>
            )}
            {loading && (
              <tr>
                <td colSpan={8} className="p-8 text-center text-muted-foreground">
                  Đang tải dữ liệu...
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="text-muted-foreground">
          Trang {page}/{totalPages} · {total.toLocaleString("vi-VN")} variant
        </p>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Trang trước
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={page >= totalPages || loading}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Trang sau
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Quy tắc: đơn có kiện &gt; 20kg hoặc cạnh &gt; 150cm sẽ chuyển sang luồng báo giá vận chuyển thủ công; còn lại báo cước GHN tự động.
      </p>
    </div>
  );
}
