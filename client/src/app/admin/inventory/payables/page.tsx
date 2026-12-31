"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { RefreshCw, Download } from "lucide-react";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatPrice, getErrorMessage } from "@/lib/utils";
import { fetchPayablesSummary, exportAllPayablesCsv } from "@/lib/adminOpsApi";

export default function AdminPayablesSummaryPage() {
  const [data, setData] = useState<any>(null);
  const [search, setSearch] = useState("");
  const [onlyDebt, setOnlyDebt] = useState(true);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      setData(await fetchPayablesSummary({ search, onlyDebt }));
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được tổng hợp công nợ"));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlyDebt]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const blob = await exportAllPayablesCsv();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tong-hop-cong-no-ncc.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(getErrorMessage(e, "Không xuất được CSV"));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Công nợ nhà cung cấp"
        description="Tổng hợp số dư công nợ tất cả nhà cung cấp và xuất báo cáo."
        actions={
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              Tải lại
            </Button>
            <Button variant="outline" onClick={() => void exportCsv()} disabled={exporting}>
              <Download className="mr-2 h-4 w-4" />
              {exporting ? "Đang xuất..." : "Xuất CSV"}
            </Button>
          </div>
        }
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Tổng công nợ còn phải trả</p>
          <p className="text-2xl font-black text-primary">{formatPrice(data?.totalOutstanding || 0, "0 ₫")}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Số NCC đang hiển thị</p>
          <p className="text-2xl font-black">{data?.total ?? 0}</p>
        </Card>
      </div>
      <Card className="p-4 flex flex-wrap gap-3 items-center">
        <Input
          className="max-w-xs"
          placeholder="Tìm tên / mã NCC..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void load();
          }}
        />
        <Button size="sm" variant="outline" onClick={() => void load()}>Lọc</Button>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={onlyDebt} onChange={(e) => setOnlyDebt(e.target.checked)} />
          Chỉ NCC còn nợ
        </label>
      </Card>
      <Card className="p-0 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/40 text-left text-muted-foreground">
              <th className="p-3">Mã NCC</th>
              <th className="p-3">Tên nhà cung cấp</th>
              <th className="p-3 text-right">Công nợ</th>
              <th className="p-3 text-right">Số chứng từ</th>
              <th className="p-3">Giao dịch gần nhất</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {(data?.suppliers || []).map((s: any) => (
              <tr key={s.id} className="border-b">
                <td className="p-3 font-mono text-xs">{s.code}</td>
                <td className="p-3 font-semibold">{s.name}</td>
                <td className="p-3 text-right font-bold">{formatPrice(s.balance, "0 ₫")}</td>
                <td className="p-3 text-right">{s.entries}</td>
                <td className="p-3 text-xs text-muted-foreground">
                  {s.lastEntryAt ? new Date(s.lastEntryAt).toLocaleString("vi-VN") : "-"}
                </td>
                <td className="p-3 text-right">
                  <Link href={`/admin/inventory/suppliers/${s.id}/payables`} className="text-xs font-semibold text-primary underline">
                    Sổ chi tiết →
                  </Link>
                </td>
              </tr>
            ))}
            {!loading && !(data?.suppliers || []).length && (
              <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">Không có công nợ phù hợp.</td></tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
