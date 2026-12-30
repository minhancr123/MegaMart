"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import axiosClient from "@/lib/axiosClient";
import { inventoryApi, type SupplierPayablesResult } from "@/lib/inventoryApi";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { getErrorMessage, formatPrice } from "@/lib/utils";
import { ArrowLeft, Loader2 } from "lucide-react";

export default function SupplierPayablesPage() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<SupplierPayablesResult | null>(null);
  const [supplier, setSupplier] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [page, setPage] = useState(1);
  const [type, setType] = useState("");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [exporting, setExporting] = useState(false);
  const filters = () => ({
    type: type || undefined,
    search: search.trim() || undefined,
    from: from || undefined,
    to: to || undefined,
  });
  const load = async (targetPage = page) => {
    try {
      setLoading(true);
      const [p, s]: any = await Promise.all([
        inventoryApi.getSupplierPayables(id, {
          page: targetPage,
          limit: 10,
          ...filters(),
        }),
        inventoryApi.getSupplier(id),
      ]);
      setData(p?.data ?? p);
      setSupplier(s?.data ?? s);
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được công nợ NCC"));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (id) void load(page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, page, type, from, to]);
  const applySearch = () => {
    setPage(1);
    void load(1);
  };
  const exportCsv = async () => {
    try {
      setExporting(true);
      const blob = await inventoryApi.exportSupplierPayablesCsv(id, filters());
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cong-no-${supplier?.code || id}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(getErrorMessage(e, "Không xuất được CSV"));
    } finally {
      setExporting(false);
    }
  };
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      setSaving(true);
      await inventoryApi.recordSupplierPayment(id, {
        amount: Number(fd.get("amount")),
        reference: String(fd.get("reference") || ""),
        note: String(fd.get("note") || ""),
      });
      toast.success("Đã ghi nhận thanh toán NCC");
      e.currentTarget.reset();
      await load();
    } catch (err) {
      toast.error(getErrorMessage(err, "Không ghi nhận được thanh toán"));
    } finally {
      setSaving(false);
    }
  };
  if (loading && !data)
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link href="/admin/inventory/suppliers">
          <Button variant="ghost" size="icon"><ArrowLeft className="h-5 w-5" /></Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold">Công nợ nhà cung cấp</h1>
          <p className="text-sm text-muted-foreground">
            {supplier?.name} ({supplier?.code}) · Số dư còn phải trả:{" "}
            <strong>{formatPrice(data?.balance || 0, "0 ₫")}</strong>
          </p>
        </div>
      </div>
      <Card>
        <CardHeader><CardTitle className="text-base">Ghi nhận thanh toán NCC</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={submit} className="grid gap-3 md:grid-cols-4 items-end">
            <div className="space-y-1">
              <Label>Số tiền (đ)</Label>
              <Input name="amount" type="number" min={1} max={data?.balance || undefined} required />
            </div>
            <div className="space-y-1">
              <Label>Mã chứng từ *</Label>
              <Input name="reference" placeholder="VD: UNC-2026-001" required />
            </div>
            <div className="space-y-1">
              <Label>Ghi chú</Label>
              <Input name="note" placeholder="Tùy chọn" />
            </div>
            <Button type="submit" disabled={saving || !data?.balance}>
              {saving ? "Đang lưu..." : "Ghi nhận"}
            </Button>
          </form>
          {data && data.balance <= 0 && (
            <p className="mt-2 text-xs text-muted-foreground">Hiện không còn công nợ để thanh toán.</p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle className="text-base">Sổ công nợ</CardTitle>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void exportCsv()}
            disabled={exporting}
          >
            {exporting ? "Đang xuất..." : "Xuất CSV"}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Loại</Label>
              <select
                className="h-9 rounded-md border bg-background px-2 text-sm"
                value={type}
                onChange={(e) => {
                  setPage(1);
                  setType(e.target.value);
                }}
              >
                <option value="">Tất cả</option>
                <option value="PAYABLE">Công nợ</option>
                <option value="PAYMENT">Thanh toán</option>
                <option value="RETURN">Trả hàng</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Từ ngày</Label>
              <Input type="date" value={from} onChange={(e) => { setPage(1); setFrom(e.target.value); }} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Đến ngày</Label>
              <Input type="date" value={to} onChange={(e) => { setPage(1); setTo(e.target.value); }} />
            </div>
            <div className="space-y-1 flex-1 min-w-44">
              <Label className="text-xs">Tìm chứng từ / ghi chú</Label>
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") applySearch();
                }}
                placeholder="VD: UNC-2026-001"
              />
            </div>
            <Button variant="outline" onClick={applySearch} disabled={loading}>
              Lọc
            </Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2">Ngày</th>
                  <th>Loại</th>
                  <th>Chứng từ</th>
                  <th>Ghi chú</th>
                  <th className="text-right">Số tiền</th>
                </tr>
              </thead>
              <tbody>
                {(data?.entries || []).map((e) => (
                  <tr key={e.id} className="border-b">
                    <td className="py-2">{new Date(e.createdAt).toLocaleString("vi-VN")}</td>
                    <td>{e.type}</td>
                    <td>{e.reference || "-"}</td>
                    <td>{e.note || "-"}</td>
                    <td className={`text-right font-medium ${e.amount < 0 ? "text-emerald-700" : ""}`}>
                      {formatPrice(e.amount)}
                    </td>
                  </tr>
                ))}
                {!data?.entries?.length && (
                  <tr><td colSpan={5} className="py-6 text-center text-muted-foreground">Chưa có giao dịch công nợ.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          {data?.meta && data.meta.totalPages > 1 && (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                Trang {data.meta.page}/{data.meta.totalPages} · {data.meta.total} chứng từ
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Trước
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page >= data.meta.totalPages || loading}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Sau
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
