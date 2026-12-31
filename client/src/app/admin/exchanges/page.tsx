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
import { fetchAdminExchanges, reviewAdminExchange } from "@/lib/adminOpsApi";

const STATUS: Record<string, string> = {
  REQUESTED: "Chờ duyệt",
  APPROVED: "Đã duyệt",
  RECEIVED: "Đã nhận hàng",
  SHIPPED: "Đang giao thay thế",
  COMPLETED: "Hoàn tất",
  REJECTED: "Từ chối",
  CANCELED: "Đã hủy",
};
const TABS = ["REQUESTED", "APPROVED", "RECEIVED", "SHIPPED", "COMPLETED", "REJECTED", "ALL"];
const ITEMS = (v: any) => (Array.isArray(v) ? v : []);

export default function AdminExchangesPage() {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState("REQUESTED");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = async (st = status) => {
    setLoading(true);
    try {
      setRows(await fetchAdminExchanges(st));
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được yêu cầu đổi hàng"));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load(status);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const act = async (id: string, action: "approve" | "reject") => {
    setBusyId(id);
    try {
      await reviewAdminExchange(id, { action, note: notes[id] || undefined });
      toast.success(action === "approve" ? "Đã duyệt đổi hàng & tạo đơn thay thế" : "Đã từ chối yêu cầu");
      await load();
    } catch (e) {
      toast.error(getErrorMessage(e, "Không xử lý được yêu cầu"));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Yêu cầu đổi hàng"
        description="Duyệt đổi hàng, theo dõi đơn thay thế liên kết và trạng thái nhận hàng trả."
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
            {STATUS[t] || "Tất cả"}
          </Button>
        ))}
      </div>
      {!rows.length && !loading && (
        <Card className="p-8 text-center text-sm text-muted-foreground">Không có yêu cầu đổi hàng.</Card>
      )}
      <div className="space-y-3">
        {rows.map((ex) => (
          <Card key={ex.id} className="p-4 space-y-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-bold">{ex.code} · {ex.reason}</p>
                <p className="text-xs text-muted-foreground">
                  {new Date(ex.createdAt).toLocaleString("vi-VN")}
                  {ex.note ? ` · ${ex.note}` : ""}
                </p>
              </div>
              <Badge variant={ex.status === "COMPLETED" ? "success" : ex.status === "REJECTED" ? "destructive" : "secondary"}>
                {STATUS[ex.status] || ex.status}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-4 text-xs">
              <Link className="font-semibold text-primary underline" href={`/admin/orders/${ex.originalOrderId}`}>
                Đơn gốc: {ex.originalOrder?.code || ex.originalOrderId}
              </Link>
              {ex.replacementOrder ? (
                <Link className="font-semibold text-primary underline" href={`/admin/orders/${ex.replacementOrder.id}`}>
                  Đơn thay thế: {ex.replacementOrder.code} ({ex.replacementOrder.status})
                </Link>
              ) : (
                <span className="text-muted-foreground">Chưa có đơn thay thế</span>
              )}
            </div>
            <div className="grid gap-1 text-xs text-muted-foreground md:grid-cols-2">
              <span>Đổi trả: {ITEMS(ex.returnItems).map((i: any) => `${i.variantId} x${i.quantity}`).join(", ")}</span>
              <span>Thay thế: {ITEMS(ex.replacementItems).map((i: any) => `${i.variantId} x${i.quantity}`).join(", ")}</span>
            </div>
            {ex.status === "REQUESTED" && (
              <div className="flex flex-wrap gap-2 items-center">
                <input
                  className="h-9 flex-1 min-w-48 rounded-md border bg-background px-3 text-xs"
                  placeholder="Ghi chú duyệt / lý do từ chối"
                  value={notes[ex.id] || ""}
                  onChange={(e) => setNotes((n) => ({ ...n, [ex.id]: e.target.value }))}
                />
                <Button size="sm" disabled={busyId === ex.id} onClick={() => void act(ex.id, "approve")}>
                  Duyệt & tạo đơn thay thế
                </Button>
                <Button size="sm" variant="outline" disabled={busyId === ex.id} onClick={() => void act(ex.id, "reject")}>
                  Từ chối
                </Button>
              </div>
            )}
            {ex.status === "APPROVED" && (
              <Link className="text-xs font-semibold text-primary underline" href={`/admin/orders/${ex.originalOrderId}`}>
                Mở đơn gốc để nhận hàng đổi trả vào kho →
              </Link>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}
