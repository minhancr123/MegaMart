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
import { createCodRemittance, listCodRemittances } from "@/lib/orderApi";
const rows = (res: any) =>
  Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
export default function ReconciliationPage() {
  const [receipts, setReceipts] = useState<any[]>([]);
  const [failures, setFailures] = useState<any[]>([]);
  const [quotes, setQuotes] = useState<any[]>([]);
  const [remittances, setRemittances] = useState<any[]>([]);
  const [remitSaving, setRemitSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true);
    try {
      const [r, f, q, cr] = await Promise.all([
        axiosClient.get("/payment/reconciliation"),
        axiosClient.get("/webhook-inbox/failures"),
        listManualShippingQuotes(),
        listCodRemittances().catch(() => []),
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
      <Card className="p-6 space-y-3">
        <h2 className="text-xl font-semibold">Giao dịch cần kiểm tra</h2>
        <p className="text-sm text-muted-foreground">
          Đối chiếu với sao kê trước khi xác nhận thanh toán hoặc tạo yêu cầu
          hoàn. Các giao dịch sai số tiền, sai tài khoản hoặc đến sau hủy không
          tự chuyển đơn sang đã thanh toán.
        </p>
        {!receipts.length && <p>Không có giao dịch cần kiểm tra.</p>}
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
        {remittances.map((r) => (
          <div key={r.id} className="border rounded-lg p-3 text-sm space-y-1">
            <p className="font-semibold">
              {r.reference} · {Number(r.amount).toLocaleString("vi-VN")}đ · đã
              phân bổ {Number(r.allocatedAmount).toLocaleString("vi-VN")}đ
            </p>
            <p className="text-xs text-muted-foreground">
              {(r.allocations || [])
                .map(
                  (a: any) =>
                    `${a.shipment?.order?.code || ""}#${a.shipment?.sequence || ""}: ${Number(a.amount).toLocaleString("vi-VN")}đ`,
                )
                .join(" · ") || "Chưa có phân bổ"}
            </p>
          </div>
        ))}
      </Card>
      <Card className="p-6 space-y-3">
        <h2 className="text-xl font-semibold">Yêu cầu báo giá vận chuyển thủ công</h2>
        <p className="text-sm text-muted-foreground">
          Dành cho đơn hàng nặng/cồng kềnh hoặc không tự động tính cước được.
          Duyệt kèm phí vận chuyển để khách có thể đặt hàng.
        </p>
        {!quotes.length && <p>Không có yêu cầu báo giá.</p>}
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
        {!failures.length && <p>Không có thông báo thất bại.</p>}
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
