"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import axiosClient from "@/lib/axiosClient";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { toast } from "sonner";
import { getErrorMessage } from "@/lib/utils";
import {
  listManualShippingQuotes,
  reviewManualShippingQuote,
} from "@/lib/shippingApi";
import { createCodRemittance } from "@/lib/orderApi";
import { fetchCodRemittances, reverseCodRemittance } from "@/lib/adminOpsApi";
import { Badge } from "@/components/ui/badge";
const rows = (res: any) =>
  Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
export default function ReconciliationPage() {
  const [receipts, setReceipts] = useState<any[]>([]);
  const [failures, setFailures] = useState<any[]>([]);
  const [quotes, setQuotes] = useState<any[]>([]);
  const [remittances, setRemittances] = useState<any[]>([]);
  const [remitSaving, setRemitSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [codSearch, setCodSearch] = useState("");
  const [codStatus, setCodStatus] = useState("ALL");
  const [codFrom, setCodFrom] = useState("");
  const [codTo, setCodTo] = useState("");
  const [codReasons, setCodReasons] = useState<Record<string, string>>({});
  const [reversingId, setReversingId] = useState<string | null>(null);
  const load = async () => {
    setLoading(true);
    try {
      const [r, f, q, cr] = await Promise.all([
        axiosClient.get("/payment/reconciliation"),
        axiosClient.get("/webhook-inbox/failures"),
        listManualShippingQuotes(),
        fetchCodRemittances({
          search: codSearch,
          status: codStatus,
          from: codFrom,
          to: codTo,
        }).catch(() => []),
      ]);
      setReceipts(rows(r));
      setFailures(rows(f));
      setQuotes(Array.isArray(q) ? q : []);
      setRemittances(Array.isArray(cr) ? cr : []);
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được dữ liệu đối soát"));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);
  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <h1 className="text-2xl font-bold">Đối soát giao dịch và thông báo</h1>
        <Button disabled={loading} onClick={() => void load()}>
          Tải lại
        </Button>
      </div>
      {loading && (
        <p className="text-sm font-medium text-muted-foreground">Đang tải dữ liệu đối soát...</p>
      )}
      <Card className="p-6 space-y-3">
        <h2 className="text-xl font-semibold">Giao dịch cần kiểm tra</h2>
        <p className="text-sm text-muted-foreground">
          Đối chiếu với sao kê trước khi xác nhận thanh toán hoặc tạo yêu cầu
          hoàn. Các giao dịch sai số tiền, sai tài khoản hoặc đến sau hủy không
          tự chuyển đơn sang đã thanh toán.
        </p>
        {!loading && !receipts.length && <p>Không có giao dịch cần kiểm tra.</p>}
        {receipts.map((r) => (
          <div key={r.id} className="border rounded-lg p-3 space-y-1">
            <p>
              {r.provider} · {r.externalId} ·{" "}
              {Number(r.amount).toLocaleString("vi-VN")}đ
            </p>
            <p>{r.reason}</p>
            <p className="text-sm">
              {new Date(r.createdAt).toLocaleString("vi-VN")}
            </p>
            {r.orderId && (
              <Link className="underline" href={`/admin/orders/${r.orderId}`}>
                Mở đơn hàng để đối soát
              </Link>
            )}
            <form
              className="flex gap-2 mt-2"
              onSubmit={async (e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                try {
                  await axiosClient.post(
                    `/payment/reconciliation/${r.id}/resolve`,
                    { note: String(data.get("note")) },
                  );
                  await load();
                } catch (error) {
                  toast.error(
                    getErrorMessage(error, "Không lưu được kết quả đối soát"),
                  );
                }
              }}
            >
              <input
                className="border bg-background p-2 rounded-md flex-1"
                name="note"
                aria-label="Kết quả đối soát"
                placeholder="Kết quả kiểm tra và chứng từ xử lý"
                required
              />
              <Button disabled={loading}>Đánh dấu đã đối soát</Button>
            </form>
          </div>
        ))}
      </Card>
      <Card className="p-6 space-y-3">
        <h2 className="text-xl font-semibold">
          Đối soát COD gộp nhiều kiện / nhiều đơn
        </h2>
        <p className="text-sm text-muted-foreground">
          Nhập một khoản tiền carrier chuyển gộp kèm mã chứng từ; hệ thống phân
          bổ FIFO vào các kiện đã giao còn COD chưa đối soát.
        </p>
        <form
          className="flex flex-wrap gap-2 items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              setRemitSaving(true);
              await createCodRemittance({
                reference: String(fd.get("reference") || ""),
                amount: Number(fd.get("amount")),
                note: String(fd.get("note") || ""),
              });
              toast.success("Đã phân bổ tiền COD gộp");
              (e.currentTarget as HTMLFormElement).reset();
              await load();
            } catch (err) {
              toast.error(getErrorMessage(err, "Không phân bổ được COD gộp"));
            } finally {
              setRemitSaving(false);
            }
          }}
        >
          <input
            className="border bg-background p-2 rounded-md w-44"
            name="reference"
            placeholder="Mã chứng từ carrier *"
            required
          />
          <input
            className="border bg-background p-2 rounded-md w-40"
            name="amount"
            type="number"
            min={1}
            placeholder="Tổng tiền (đ) *"
            required
          />
          <input
            className="border bg-background p-2 rounded-md flex-1 min-w-40"
            name="note"
            placeholder="Ghi chú"
          />
          <Button type="submit" disabled={remitSaving || loading}>
            {remitSaving ? "Đang phân bổ..." : "Phân bổ COD gộp"}
          </Button>
        </form>
        <div className="flex flex-wrap gap-2 items-center border-t pt-3">
          <input
            className="border bg-background p-2 rounded-md w-52 text-sm"
            placeholder="Tìm mã chứng từ / ghi chú"
            value={codSearch}
            onChange={(e) => setCodSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void load();
            }}
          />
          <select
            className="border bg-background p-2 rounded-md text-sm"
            value={codStatus}
            onChange={(e) => setCodStatus(e.target.value)}
          >
            <option value="ALL">Tất cả trạng thái</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="REVERSED">REVERSED</option>
          </select>
          <input
            type="date"
            className="border bg-background p-2 rounded-md text-sm"
            value={codFrom}
            onChange={(e) => setCodFrom(e.target.value)}
            aria-label="Từ ngày"
          />
          <input
            type="date"
            className="border bg-background p-2 rounded-md text-sm"
            value={codTo}
            onChange={(e) => setCodTo(e.target.value)}
            aria-label="Đến ngày"
          />
          <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void load()}>
            Lọc chứng từ
          </Button>
        </div>
        {!loading && !remittances.length && (
          <p className="text-sm text-muted-foreground">Không có chứng từ COD phù hợp.</p>
        )}
        {remittances.map((r) => (
          <div key={r.id} className="border rounded-lg p-3 text-sm space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">
                {r.reference} · {Number(r.amount).toLocaleString("vi-VN")}đ · đã
                phân bổ {Number(r.allocatedAmount).toLocaleString("vi-VN")}đ
              </p>
              <Badge variant={r.status === "REVERSED" ? "destructive" : "success"}>
                {r.status || "ACTIVE"}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {new Date(r.createdAt).toLocaleString("vi-VN")}
              {r.note ? ` · ${r.note}` : ""}
              {r.createdBy ? ` · tạo bởi ${r.createdBy}` : ""}
            </p>
            <div className="space-y-1">
              {(r.allocations || []).map((a: any) => (
                <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1 text-xs">
                  <span>
                    {a.shipment?.order?.code ? (
                      <Link className="underline font-semibold" href={`/admin/orders/${a.shipment.order.id}`}>
                        {a.shipment.order.code}
                      </Link>
                    ) : (
                      "Đơn ?"
                    )}{" "}
                    · kiện #{a.shipment?.sequence || "?"} · {a.shipment?.order?.user?.name || a.shipment?.order?.user?.email || ""}
                  </span>
                  <span className="font-semibold">{Number(a.amount).toLocaleString("vi-VN")}đ</span>
                </div>
              ))}
              {!(r.allocations || []).length && (
                <p className="text-xs text-muted-foreground">Chưa có phân bổ</p>
              )}
            </div>
            {r.status === "REVERSED" ? (
              <p className="text-xs text-destructive">
                Đã hủy lúc {r.reversedAt ? new Date(r.reversedAt).toLocaleString("vi-VN") : "-"}
                {r.reversedBy ? ` bởi ${r.reversedBy}` : ""} · Lý do: {r.reversalReason || "-"}
              </p>
            ) : (
              <div className="flex flex-wrap gap-2 items-center border-t pt-2">
                <input
                  className="border bg-background p-2 rounded-md flex-1 min-w-48 text-xs"
                  placeholder="Lý do hủy/điều chỉnh chứng từ (bắt buộc)"
                  value={codReasons[r.id] || ""}
                  onChange={(e) => setCodReasons((prev) => ({ ...prev, [r.id]: e.target.value }))}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={reversingId === r.id || loading}
                  onClick={async () => {
                    const reason = (codReasons[r.id] || "").trim();
                    if (!reason) {
                      toast.error("Nhập lý do hủy/điều chỉnh chứng từ");
                      return;
                    }
                    if (!window.confirm("Hủy chứng từ COD gộp này và hoàn tác các phân bổ?")) return;
                    try {
                      setReversingId(r.id);
                      await reverseCodRemittance(r.id, reason);
                      toast.success("Đã hủy chứng từ COD gộp");
                      setCodReasons((prev) => ({ ...prev, [r.id]: "" }));
                      await load();
                    } catch (err) {
                      toast.error(getErrorMessage(err, "Không hủy được chứng từ COD"));
                    } finally {
                      setReversingId(null);
                    }
                  }}
                >
                  {reversingId === r.id ? "Đang hủy..." : "Hủy / điều chỉnh"}
                </Button>
              </div>
            )}
          </div>
        ))}
      </Card>
      <Card className="p-6 space-y-3">
        <h2 className="text-xl font-semibold">Yêu cầu báo giá vận chuyển thủ công</h2>
        <p className="text-sm text-muted-foreground">
          Dành cho đơn hàng nặng/cồng kềnh hoặc không tự động tính cước được.
          Duyệt kèm phí vận chuyển để khách có thể đặt hàng.
        </p>
        {!loading && !quotes.length && <p>Không có yêu cầu báo giá.</p>}
        {quotes.map((q) => (
          <div key={q.id} className="border rounded-lg p-3 space-y-2 text-sm">
            <p>
              {q.user?.email || q.user?.name || q.userId} · giỏ{" "}
              <code className="text-xs">{q.cartId}</code> · trạng thái{" "}
              <strong>{q.status}</strong>
              {q.quotedFee != null
                ? ` · phí ${Number(q.quotedFee).toLocaleString("vi-VN")}đ`
                : ""}
            </p>
            <p className="text-xs text-muted-foreground">
              Địa chỉ:{" "}
              {[
                q.address?.address,
                q.address?.ward,
                q.address?.district,
                q.address?.province,
              ]
                .filter(Boolean)
                .join(", ")}
            </p>
            <p className="text-xs text-muted-foreground">
              Hàng:{" "}
              {(Array.isArray(q.items) ? q.items : [])
                .map((i: any) => `${i.sku || i.variantId} x${i.quantity}`)
                .join(", ")}
            </p>
            {q.status === "PENDING" && (
              <form
                className="flex flex-wrap gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  const action = String(data.get("action"));
                  try {
                    await reviewManualShippingQuote(q.id, {
                      action: action as "approve" | "reject",
                      fee:
                        action === "approve"
                          ? Number(data.get("fee"))
                          : undefined,
                      note: String(data.get("note") || ""),
                    });
                    await load();
                    toast.success("Đã cập nhật báo giá vận chuyển");
                  } catch (err) {
                    toast.error(
                      getErrorMessage(err, "Không cập nhật được báo giá"),
                    );
                  }
                }}
              >
                <input
                  className="border bg-background p-2 rounded-md w-36"
                  name="fee"
                  type="number"
                  min={0}
                  aria-label="Phí vận chuyển báo giá"
                  placeholder="Phí (đ)"
                  required
                />
                <input
                  className="border bg-background p-2 rounded-md flex-1 min-w-40"
                  name="note"
                  aria-label="Ghi chú báo giá"
                  placeholder="Ghi chú"
                />
                <Button type="submit" name="action" value="approve" disabled={loading}>
                  Duyệt
                </Button>
                <Button
                  type="submit"
                  name="action"
                  value="reject"
                  variant="outline"
                  disabled={loading}
                >
                  Từ chối
                </Button>
              </form>
            )}
          </div>
        ))}
      </Card>
      <Card className="p-6 space-y-3">
        <h2 className="text-xl font-semibold">Thông báo xử lý thất bại</h2>
        <p className="text-sm text-muted-foreground">
          Thông báo đã được lưu và thử lại tự động. Sau khi xử lý nguyên nhân,
          có thể yêu cầu chạy lại.
        </p>
        {!loading && !failures.length && <p>Không có thông báo thất bại.</p>}
        {failures.map((f) => (
          <div key={f.id} className="border rounded-lg p-3 space-y-2">
            <p>
              {f.provider} · {f.attempts} lần xử lý
            </p>
            <p>{f.lastError}</p>
            <Button
              disabled={loading}
              onClick={async () => {
                try {
                  await axiosClient.post(`/webhook-inbox/${f.id}/retry`);
                  await load();
                } catch (e) {
                  toast.error(getErrorMessage(e, "Không thể chạy lại"));
                }
              }}
            >
              Thử xử lý lại
            </Button>
          </div>
        ))}
      </Card>
    </div>
  );
}
