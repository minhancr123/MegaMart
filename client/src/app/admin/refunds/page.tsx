"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { getErrorMessage } from "@/lib/utils";
import { fetchAllRefunds } from "@/lib/adminOpsApi";
import { reviewRefundRequest } from "@/lib/shippingApi";

const money = (v: any) => Number(v || 0).toLocaleString("vi-VN") + "đ";
const STATUS: Record<string, string> = {
  PENDING: "Chờ duyệt",
  APPROVED: "Đã duyệt",
  PROCESSING: "Đang xử lý",
  EXECUTED: "Đã chi tiền",
  COMPLETED: "Hoàn tất",
  REJECTED: "Từ chối",
  FAILED: "Lỗi",
};
const TABS = ["PENDING", "APPROVED", "PROCESSING", "EXECUTED", "COMPLETED", "REJECTED", "FAILED", "ALL"];

export default function AdminRefundsPage() {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState("PENDING");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = async (st = status, q = search) => {
    setLoading(true);
    try {
      setRows(await fetchAllRefunds(st, q));
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được hàng chờ hoàn tiền"));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load(status);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const act = async (id: string, action: "approve" | "reject" | "complete") => {
    setBusyId(id);
    try {
      await reviewRefundRequest(id, { action, note: notes[id] || undefined });
      toast.success("Đã cập nhật yêu cầu hoàn tiền");
      await load();
    } catch (e) {
      toast.error(getErrorMessage(e, "Không xử lý được hoàn tiền"));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Hàng chờ hoàn tiền"
        description="Duyệt, thực hiện và theo dõi toàn bộ yêu cầu hoàn tiền của khách hàng."
        actions={
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Tải lại
          </Button>
        }
      />
      <div className="flex flex-wrap gap-2 items-center">
        {TABS.map((t) => (
          <Button key={t} size="sm" variant={status === t ? "default" : "outline"} onClick={() => setStatus(t)}>
            {STATUS[t] || "Tất cả"}
          </Button>
        ))}
        <Input
          className="max-w-xs h-9"
          placeholder="Tìm mã đơn / lý do..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void load(status, search);
          }}
        />
        <Button size="sm" variant="outline" onClick={() => void load(status, search)}>Tìm</Button>
      </div>
      {!rows.length && !loading && (
        <Card className="p-8 text-center text-sm text-muted-foreground">Không có yêu cầu hoàn tiền.</Card>
      )}
      <div className="space-y-3">
        {rows.map((r) => (
          <Card key={r.id} className="p-4 space-y-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-bold">
                  {money(r.amount)} · {r.reason}
                </p>
                <p className="text-xs text-muted-foreground">
                  {r.order?.code ? (
                    <Link className="text-primary underline font-semibold" href={`/admin/orders/${r.order.id}`}>
                      Đơn {r.order.code}
                    </Link>
                  ) : (
                    "Không rõ đơn"
                  )}{" "}
                  · {r.order?.user?.name || r.order?.user?.email || "Khách"} ·{" "}
                  {new Date(r.createdAt).toLocaleString("vi-VN")} · Kênh {r.channel || r.method}
                </p>
              </div>
              <Badge variant={r.status === "COMPLETED" ? "success" : r.status === "REJECTED" || r.status === "FAILED" ? "destructive" : "secondary"}>
                {STATUS[r.status] || r.status}
              </Badge>
            </div>
            {r.items?.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Theo dòng hàng: {r.items.map((i: any) => `${i.variantId} x${i.quantity} (${money(i.amount)})`).join(", ")}
              </p>
            )}
            {r.failureReason && <p className="text-xs text-amber-700">{r.failureReason}</p>}
            {r.status !== "COMPLETED" && r.status !== "REJECTED" && (
              <div className="flex flex-wrap gap-2 items-center pt-1">
                <Input
                  className="max-w-md h-9 text-xs"
                  placeholder="Ghi chú / mã giao dịch hoàn tiền"
                  value={notes[r.id] || ""}
                  onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))}
                />
                {r.status === "PENDING" && (
                  <>
                    <Button size="sm" disabled={busyId === r.id} onClick={() => void act(r.id, "approve")}>Duyệt</Button>
                    <Button size="sm" variant="outline" disabled={busyId === r.id} onClick={() => void act(r.id, "reject")}>Từ chối</Button>
                  </>
                )}
                {["APPROVED", "PROCESSING", "EXECUTED"].includes(r.status) && (
                  <Button size="sm" disabled={busyId === r.id} onClick={() => void act(r.id, "complete")}>
                    {r.status === "EXECUTED" ? "Hoàn tất ghi sổ" : r.channel === "MANUAL" ? "Xác nhận đã chuyển tiền" : "Thực hiện / tiếp tục hoàn tiền"}
                  </Button>
                )}
              </div>
            )}
            {r.status === "COMPLETED" && (
              <Link className="text-xs font-semibold text-primary underline" href={`/admin/orders/${r.order?.id}`}>
                Xem đơn hàng →
              </Link>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}
