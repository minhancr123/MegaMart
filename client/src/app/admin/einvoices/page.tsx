"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { getErrorMessage } from "@/lib/utils";
import { fetchAdminEInvoices } from "@/lib/adminOpsApi";

const TABS = ["ALL", "ISSUED", "FAILED", "PENDING"];

export default function AdminEInvoicesPage() {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState("ALL");
  const [loading, setLoading] = useState(false);
  const load = async (st = status) => {
    setLoading(true);
    try {
      setRows(await fetchAdminEInvoices(st));
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được danh sách hóa đơn"));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load(status);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Hóa đơn điện tử"
        description="Danh sách hóa đơn đã phát hành, trạng thái ký/xác minh và liên kết về đơn hàng."
        actions={
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Tải lại
          </Button>
        }
      />
      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Button key={t} size="sm" variant={status === t ? "default" : "outline"} onClick={() => setStatus(t)}>
            {t === "ALL" ? "Tất cả" : t}
          </Button>
        ))}
      </div>
      {!rows.length && !loading ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Chưa có hóa đơn điện tử. Vào chi tiết đơn đã thanh toán và bấm “Xuất HĐĐT”.
        </Card>
      ) : (
        <div className="grid gap-3">
          {rows.map((r) => (
            <Card key={r.id} className="p-4 space-y-2 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-bold">{r.invoiceNumber}</p>
                  <p className="text-xs text-muted-foreground">
                    {r.order?.code ? (
                      <Link className="text-primary underline font-semibold" href={`/admin/orders/${r.order.id}`}>
                        Đơn {r.order.code}
                      </Link>
                    ) : (
                      r.orderId
                    )}{" "}
                    · {r.order?.user?.name || r.order?.user?.email || "Khách"} ·{" "}
                    {r.issuedAt ? new Date(r.issuedAt).toLocaleString("vi-VN") : "-"}
                  </p>
                </div>
                <div className="flex gap-2 items-center">
                  <Badge variant={r.status === "ISSUED" ? "success" : r.status === "FAILED" ? "destructive" : "secondary"}>
                    {r.status}
                  </Badge>
                  <Badge variant={r.verified ? "success" : "warning"}>
                    {r.verified ? "Chữ ký hợp lệ" : "Chưa xác minh"}
                  </Badge>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Provider: {r.provider} · Mã xác thực: {r.taxAuthorityCode || "-"}
                {r.lookupUrl ? ` · Tra cứu: ${r.lookupUrl}` : ""}
              </p>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
