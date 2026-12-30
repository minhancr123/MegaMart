"use client";
import { useEffect, useRef, useState } from "react";
import axiosClient from "@/lib/axiosClient";
import { inventoryApi } from "@/lib/inventoryApi";
import {
  listRefundRequests,
  requestRefund,
  reviewRefundRequest,
  type RefundRequestItem,
} from "@/lib/shippingApi";
import { getErrorMessage } from "@/lib/utils";
import { shippingStatusName } from "@/lib/shippingLabels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { toast } from "sonner";

const money = (v: unknown) => Number(v || 0).toLocaleString("vi-VN") + "đ";
export function OrderFinanceOperations({
  order,
  onRefresh,
}: {
  order: any;
  onRefresh: () => void | Promise<void>;
}) {
  const [refunds, setRefunds] = useState<RefundRequestItem[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const keys = useRef(new Map<string, string>());
  const keyFor = (value: string) => {
    if (!keys.current.has(value)) keys.current.set(value, crypto.randomUUID());
    return keys.current.get(value)!;
  };
  const loadRefunds = () => listRefundRequests(order.id).then(setRefunds);
  useEffect(() => {
    loadRefunds().catch(() => toast.error("Không tải được yêu cầu hoàn tiền"));
    inventoryApi
      .getWarehouses()
      .then((r) => setWarehouses(r.data || []))
      .catch(() => {});
  }, [order.id]);
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      // A completed action must use a fresh key next time; retries after a
      // failure keep the cached key for the same payload.
      keys.current.clear();
      await loadRefunds();
      await onRefresh();
      toast.success("Đã cập nhật nghiệp vụ");
    } catch (error) {
      toast.error(getErrorMessage(error, "Không thể xử lý nghiệp vụ"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-6 space-y-5 mb-6">
      <h2 className="text-xl font-bold">Đối soát tiền và nhận hàng trả</h2>
      <p className="text-sm text-muted-foreground">
        Hoàn tiền không nhập lại kho. Chỉ ghi nhận hàng bán được sau khi kho
        thực nhận và kiểm tra chất lượng.
      </p>
      <div className="space-y-3">
        {order.payments?.map((p: any) => (
          <div key={p.id} className="border rounded-lg p-3 space-y-2">
            <p>
              {p.provider} · {p.status} · Giá trị {money(p.amount)} · Đã hoàn{" "}
              {money(p.refundedAmount)} · Đã đối soát nhận{" "}
              {money(p.settledAmount)}
            </p>
            {["COD", "OTHER"].includes(p.provider) &&
              ["PAID", "REFUNDED"].includes(p.status) &&
              Number(p.settledAmount || 0) < Number(p.amount) && (
                <form
                  className="flex flex-wrap gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget);
                    void run(() =>
                      axiosClient.post(`/payment/${p.id}/settle-cod`, {
                        amount: Number(data.get("amount")),
                        reference: String(data.get("reference")),
                      }),
                    );
                  }}
                >
                  <Input
                    aria-label="Số tiền COD thực nhận"
                    name="amount"
                    type="number"
                    min="1"
                    max={Number(p.amount) - Number(p.settledAmount || 0)}
                    defaultValue={
                      Number(p.amount) - Number(p.settledAmount || 0)
                    }
                    required
                    className="max-w-48"
                  />
                  <Input
                    aria-label="Mã chứng từ đối soát COD"
                    name="reference"
                    placeholder="Mã chứng từ / kỳ đối soát"
                    required
                    className="max-w-72"
                  />
                  <Button type="submit" disabled={busy}>
                    Xác nhận COD đã về
                  </Button>
                </form>
              )}
          </div>
        ))}
      </div>
      {Array.isArray(order.shipments) && order.shipments.length > 0 && (
        <div className="space-y-3">
          <h3 className="font-semibold">Kiện hàng & COD theo kiện</h3>
          {order.shipments.map((s: any) => {
            const codRemaining =
              Number(s.codAmount || 0) - Number(s.codSettledAmount || 0);
            const shipStatus = String(s.shippingStatus || "").toLowerCase();
            const isCancelled = ["cancelled", "cancel"].includes(shipStatus);
            const activeShipments = order.shipments.filter(
              (x: any) =>
                !["cancelled", "cancel"].includes(
                  String(x.shippingStatus || "").toLowerCase(),
                ),
            );
            const canCancelShipment =
              [
                "PENDING",
                "PAID",
                "CONFIRMED",
                "PROCESSING",
                "SHIPPING",
              ].includes(order.status) &&
              activeShipments.length > 1 &&
              !isCancelled &&
              !["delivered", "shipped"].includes(shipStatus);
            return (
              <div key={s.id} className="border rounded-lg p-3 space-y-2 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <p className="font-medium">
                    Kiện #{s.sequence} ·{" "}
                    {s.warehouse?.name || s.warehouseId}
                    {s.warehouse?.code ? ` (${s.warehouse.code})` : ""}
                    {s.shippingOrderCode ? ` · ${s.shippingOrderCode}` : ""}
                  </p>
                  <span className="text-xs text-muted-foreground">
                    {shippingStatusName(s.shippingStatus || "")}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Phí: {money(s.fee)} · COD: {money(s.codAmount)} · Đã đối soát:{" "}
                  {money(s.codSettledAmount)}
                  {s.parcel
                    ? ` · ${s.parcel.weight}g ${s.parcel.length}x${s.parcel.width}x${s.parcel.height}cm`
                    : " · báo giá thủ công"}
                </p>
                {codRemaining > 0 &&
                  !isCancelled &&
                  (shipStatus === "delivered" ? (
                    <form
                      className="flex flex-wrap gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const data = new FormData(e.currentTarget);
                        void run(() =>
                          axiosClient.post(
                            `/payment/order/${order.id}/shipments/${s.id}/settle-cod`,
                            {
                              amount: Number(data.get("amount")),
                              reference: String(data.get("reference")),
                            },
                          ),
                        );
                      }}
                    >
                      <Input
                        aria-label={`Số tiền COD kiện ${s.sequence}`}
                        name="amount"
                        type="number"
                        min="1"
                        max={codRemaining}
                        defaultValue={codRemaining}
                        required
                        className="max-w-40"
                      />
                      <Input
                        name="reference"
                        placeholder="Mã chứng từ COD"
                        required
                        className="max-w-60"
                      />
                      <Button size="sm" type="submit" disabled={busy}>
                        Đối soát COD kiện
                      </Button>
                    </form>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Chỉ đối soát COD sau khi kiện giao thành công.
                    </p>
                  ))}
                {canCancelShipment && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-destructive"
                    disabled={busy}
                    onClick={() => {
                      if (
                        !confirm(
                          `Hủy kiện #${s.sequence}? Hàng giữ của kiện sẽ được xả và đơn sẽ tính lại tiền.`,
                        )
                      )
                        return;
                      void run(() =>
                        axiosClient.post(
                          `/orders/${order.id}/shipments/${s.id}/cancel`,
                        ),
                      );
                    }}
                  >
                    Hủy kiện này
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
      <details className="border rounded-lg p-3">
        <summary className="cursor-pointer font-medium">
          Tạo yêu cầu hoàn tiền
        </summary>
        <form
          className="grid gap-3 mt-3 md:grid-cols-2 border-b pb-4 mb-4"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const orderItemId = String(data.get("orderItemId") || "");
            const quantity = Number(data.get("itemQuantity"));
            const reason = String(data.get("itemReason") || "");
            void run(() =>
              requestRefund(order.id, {
                reason,
                method: "ORIGINAL_GATEWAY",
                items: [{ orderItemId, quantity }],
                idempotencyKey: keyFor(
                  JSON.stringify(["item", order.id, orderItemId, quantity, reason]),
                ),
              }),
            );
          }}
        >
          <select
            aria-label="Dòng hàng cần hoàn"
            name="orderItemId"
            className="border bg-background p-2 rounded-md"
            required
          >
            {(order.items || []).map((it: any) => (
              <option key={it.id} value={it.id}>
                {it.variant?.product?.name || it.variantId} · SL {it.quantity}
              </option>
            ))}
          </select>
          <Input
            aria-label="Số lượng hoàn theo dòng hàng"
            name="itemQuantity"
            type="number"
            min="1"
            defaultValue={1}
            required
          />
          <Input
            aria-label="Lý do hoàn theo dòng hàng"
            name="itemReason"
            placeholder="Lý do hoàn theo dòng hàng"
            required
          />
          <Button type="submit" disabled={busy || !(order.items || []).length}>
            Hoàn theo dòng hàng
          </Button>
        </form>
        <form
          className="grid gap-3 mt-3 md:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const amount = Number(data.get("amount"));
            const reason = String(data.get("reason"));
            const method = String(data.get("method"));
            void run(() =>
              requestRefund(order.id, {
                amount,
                reason,
                method,
                idempotencyKey: keyFor(
                  JSON.stringify([order.id, amount, reason, method]),
                ),
              }),
            );
          }}
        >
          <Input
            aria-label="Số tiền đề nghị hoàn"
            name="amount"
            type="number"
            min="1"
            placeholder="Số tiền hoàn (đ)"
            required
          />
          <Input
            aria-label="Lý do hoàn tiền"
            name="reason"
            placeholder="Lý do hoàn tiền"
            required
          />
          <select
            aria-label="Kênh hoàn tiền"
            name="method"
            className="border bg-background p-2 rounded-md"
          >
            <option value="WALLET">Hoàn vào ví MegaMart</option>
            <option value="ORIGINAL_GATEWAY">
              Theo kênh gốc / đối soát thủ công
            </option>
          </select>
          <Button type="submit" disabled={busy}>
            Gửi yêu cầu duyệt
          </Button>
        </form>
      </details>
      {refunds.map((r) => (
        <div key={r.id} className="border rounded-lg p-3 space-y-2">
          <p>
            {money(r.amount)} · {r.status} · {r.channel} · {r.reason}
          </p>
          {r.items && r.items.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Theo dòng hàng:{" "}
              {r.items
                .map(
                  (it) =>
                    `${it.variantId} x${it.quantity} (${money(it.amount)})`,
                )
                .join(", ")}
            </p>
          )}
          {r.failureReason && (
            <p role="status" className="text-sm text-amber-700">
              {r.failureReason}
            </p>
          )}
          {r.status !== "COMPLETED" && (
            <Input
              aria-label="Ghi chú và chứng từ hoàn tiền"
              placeholder="Ghi chú / mã giao dịch đã hoàn thủ công"
              value={notes[r.id] || ""}
              onChange={(e) =>
                setNotes((n) => ({ ...n, [r.id]: e.target.value }))
              }
            />
          )}
          <div className="flex gap-2">
            {r.status === "PENDING" && (
              <>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      reviewRefundRequest(r.id, {
                        action: "approve",
                        note: notes[r.id],
                      }),
                    )
                  }
                >
                  Duyệt
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      reviewRefundRequest(r.id, {
                        action: "reject",
                        note: notes[r.id],
                      }),
                    )
                  }
                >
                  Từ chối
                </Button>
              </>
            )}
            {["APPROVED", "PROCESSING", "EXECUTED"].includes(r.status) && (
              <Button
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    reviewRefundRequest(r.id, {
                      action: "complete",
                      note: notes[r.id],
                    }),
                  )
                }
              >
                {r.status === "EXECUTED"
                  ? "Hoàn tất ghi sổ"
                  : r.channel === "MANUAL"
                    ? "Xác nhận đã chuyển tiền"
                    : "Thực hiện / tiếp tục hoàn tiền"}
              </Button>
            )}
          </div>
        </div>
      ))}
      {!order.allocations?.length &&
        ["PENDING", "PAID", "PROCESSING", "CONFIRMED"].includes(
          order.status,
        ) && (
          <details className="border rounded-lg p-3">
            <summary>Phân bổ kho cho đơn cũ</summary>
            <p className="text-sm text-muted-foreground my-2">
              Kho và thông tin đóng gói phải được xác minh. Phí vận chuyển thực
              tế có thể khác phí đã thu của đơn cũ.
            </p>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                void run(() =>
                  axiosClient.post(`/orders/${order.id}/stock-allocation`, {
                    warehouseId: data.get("warehouseId"),
                  }),
                );
              }}
            >
              <select
                aria-label="Kho xuất đơn cũ"
                name="warehouseId"
                required
                className="border bg-background p-2 rounded-md"
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.code})
                  </option>
                ))}
              </select>
              <Button disabled={busy}>Phân bổ kho</Button>
            </form>
          </details>
        )}
      {order.allocations
        ?.filter(
          (a: any) => a.status === "SHIPPED" && a.returnedQuantity < a.quantity,
        )
        .map((a: any) => (
          <details key={a.id} className="border rounded-lg p-3">
            <summary>
              Nhận hàng trả (theo kiện/kho) ·{" "}
              {order.shipments?.find(
                (s: any) => s.warehouseId === a.warehouseId,
              )
                ? `Kiện #${order.shipments.find((s: any) => s.warehouseId === a.warehouseId).sequence} · `
                : ""}
              {a.warehouse?.name || a.warehouseId || ""} ·{" "}
              {order.items?.find((i: any) => i.variantId === a.variantId)
                ?.variant?.sku || a.variantId}{" "}
              · Đã nhận {a.returnedQuantity}/{a.quantity}
            </summary>
            <form
              className="grid gap-3 mt-3 md:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const body = {
                  allocationId: a.id,
                  quantity: Number(data.get("quantity")),
                  disposition: String(data.get("disposition")),
                  serials: String(data.get("serials") || "")
                    .split(/[\n,]+/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                  note: String(data.get("note")),
                };
                void run(() =>
                  axiosClient.post(`/orders/${order.id}/stock-returns`, {
                    ...body,
                    idempotencyKey: keyFor(JSON.stringify(body)),
                  }),
                );
              }}
            >
              <Input
                aria-label="Số lượng hàng thực nhận trả"
                name="quantity"
                type="number"
                min="1"
                max={a.quantity - a.returnedQuantity}
                defaultValue="1"
                required
              />
              <select
                aria-label="Kết quả kiểm tra hàng trả"
                name="disposition"
                className="border bg-background rounded-md p-2"
              >
                <option value="SELLABLE">Đã kiểm tra: được bán lại</option>
                <option value="DAMAGED">Hư hỏng: không nhập tồn bán</option>
              </select>
              <Input
                aria-label="Serial hàng trả"
                name="serials"
                placeholder="Serial thực nhận, phân cách bằng dấu phẩy"
              />
              <Input
                aria-label="Biên bản kiểm tra hàng trả"
                name="note"
                placeholder="Biên bản nhận trả và kiểm tra chất lượng"
                required
              />
              <Button disabled={busy}>Ghi nhận hàng thực nhận</Button>
            </form>
          </details>
        ))}
    </Card>
  );
}
