"use client";
import { useEffect, useState } from "react";
import {
  listManualShippingQuotes,
  reviewManualShippingQuote,
  type ManualShippingQuote,
} from "@/lib/shippingApi";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { getErrorMessage } from "@/lib/utils";
import { Loader2, RefreshCw } from "lucide-react";

const STATUS_LABELS: Record<string, string> = {
  PENDING: "Chờ duyệt",
  APPROVED: "Đã duyệt",
  REJECTED: "Từ chối",
  USED: "Đã dùng",
  EXPIRED: "Hết hạn",
};

export default function ShippingQuotesPage() {
  const [quotes, setQuotes] = useState<ManualShippingQuote[]>([]);
  const [status, setStatus] = useState<string>("PENDING");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [fees, setFees] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = async (st = status) => {
    setLoading(true);
    try {
      setQuotes(await listManualShippingQuotes(st || undefined));
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được yêu cầu báo giá"));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load(status);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const review = async (q: ManualShippingQuote, action: "approve" | "reject") => {
    if (action === "approve") {
      const fee = Number(fees[q.id]);
      if (!Number.isFinite(fee) || fee < 0) {
        toast.error("Nhập phí vận chuyển hợp lệ");
        return;
      }
    }
    setBusyId(q.id);
    try {
      await reviewManualShippingQuote(q.id, {
        action,
        fee: action === "approve" ? Number(fees[q.id]) : undefined,
        note: notes[q.id] || "",
      });
      toast.success(action === "approve" ? "Đã duyệt báo giá" : "Đã từ chối");
      await load();
    } catch (e) {
      toast.error(getErrorMessage(e, "Không cập nhật được báo giá"));
    } finally {
      setBusyId(null);
    }
  };

  const tabs = ["PENDING", "APPROVED", "REJECTED", "USED", "EXPIRED", "ALL"];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Báo giá vận chuyển thủ công</h1>
          <p className="text-sm text-muted-foreground">
            Duyệt phí vận chuyển cho đơn hàng nặng/cồng kềnh hoặc không tự tính cước được.
          </p>
        </div>
        <Button variant="outline" onClick={() => void load(status)} disabled={loading}>
          <RefreshCw className={`mr-1.5 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Tải lại
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <Button
            key={t}
            size="sm"
            variant={status === t ? "default" : "outline"}
            onClick={() => setStatus(t)}
          >
            {t === "ALL" ? "Tất cả" : STATUS_LABELS[t] || t}
          </Button>
        ))}
      </div>
      {loading && !quotes.length && (
        <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
      )}
      {!loading && !quotes.length && (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">Không có yêu cầu báo giá.</CardContent></Card>
      )}
      <div className="space-y-3">
        {quotes.map((q) => {
          const addr = q.address || {};
          const items = Array.isArray(q.items) ? q.items : [];
          return (
            <Card key={q.id}>
              <CardContent className="pt-5 space-y-3 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">
                      {q.user?.name || q.user?.email || "Khách"} · Giỏ {q.cartId.slice(-8)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {addr.fullName} · {addr.phone} · {[addr.address, addr.ward, addr.district, addr.province].filter(Boolean).join(", ")}
                    </p>
                  </div>
                  <span className="rounded-full border px-2 py-0.5 text-xs font-medium">
                    {STATUS_LABELS[q.status] || q.status}
                    {q.quotedFee != null ? ` · ${Number(q.quotedFee).toLocaleString("vi-VN")}đ` : ""}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Mặt hàng: {items.map((i: any) => `${i.sku || i.variantId} x${i.quantity}`).join(", ") || "-"}
                </p>
                {q.note && <p className="text-xs">Ghi chú: {q.note}</p>}
                {q.status === "PENDING" && (
                  <div className="flex flex-wrap gap-2 items-end">
                    <div>
                      <label className="block text-xs text-muted-foreground mb-1">Phí vận chuyển (đ)</label>
                      <Input
                        type="number"
                        min={0}
                        className="w-40"
                        value={fees[q.id] || ""}
                        onChange={(e) => setFees((f) => ({ ...f, [q.id]: e.target.value }))}
                        placeholder="VD: 150000"
                      />
                    </div>
                    <div className="flex-1 min-w-48">
                      <label className="block text-xs text-muted-foreground mb-1">Ghi chú duyệt</label>
                      <Input
                        value={notes[q.id] || ""}
                        onChange={(e) => setNotes((n) => ({ ...n, [q.id]: e.target.value }))}
                        placeholder="Ghi chú nội bộ / hãng vận chuyển ngoài"
                      />
                    </div>
                    <Button disabled={busyId === q.id} onClick={() => void review(q, "approve")}>
                      Duyệt
                    </Button>
                    <Button variant="outline" disabled={busyId === q.id} onClick={() => void review(q, "reject")}>
                      Từ chối
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
