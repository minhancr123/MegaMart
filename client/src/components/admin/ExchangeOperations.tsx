"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { RefreshCw, Repeat } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  createOrderExchange,
  listOrderExchanges,
  receiveOrderExchange,
  reviewOrderExchange,
} from "@/lib/orderApi";
import { getErrorMessage } from "@/lib/utils";

const STATUS: Record<string, string> = {
  REQUESTED: "Chờ duyệt",
  APPROVED: "Đã duyệt — chờ nhận hàng",
  RECEIVED: "Đã nhận hàng — chờ giao đơn thay thế",
  SHIPPED: "Đang giao hàng thay thế",
  COMPLETED: "Hoàn tất",
  REJECTED: "Từ chối",
  CANCELED: "Đã hủy",
};

export function ExchangeOperations({
  order,
  onRefresh,
}: {
  order: any;
  onRefresh: () => void | Promise<void>;
}) {
  const [list, setList] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [variantId, setVariantId] = useState("");
  const [qty, setQty] = useState(1);
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = async () => {
    setLoading(true);
    try {
      setList(await listOrderExchanges(order.id));
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được yêu cầu đổi hàng"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      await load();
      await onRefresh();
    } catch (e) {
      toast.error(getErrorMessage(e, "Không xử lý được đổi hàng"));
    } finally {
      setBusy(false);
    }
  };

  const createRequest = () => {
    const item =
      order.items?.find((i: any) => i.variantId === variantId) ||
      order.items?.[0];
    if (!item || !reason.trim()) {
      toast.error("Chọn sản phẩm và nhập lý do đổi hàng");
      return;
    }
    const quantity = Math.max(1, Math.min(Number(qty) || 1, item.quantity));
    void run(
      () =>
        createOrderExchange(order.id, {
          reason: reason.trim(),
          returnItems: [{ variantId: item.variantId, quantity }],
          replacementItems: [{ variantId: item.variantId, quantity }],
          idempotencyKey: crypto.randomUUID(),
        }),
      "Đã tạo yêu cầu đổi hàng",
    );
  };

  const receive = (ex: any) => {
    const returnItems: any[] = Array.isArray(ex.returnItems)
      ? ex.returnItems
      : [];
    const allocations: any[] = [];
    for (const ri of returnItems) {
      const alloc = (order.allocations || []).find(
        (a: any) =>
          a.variantId === ri.variantId &&
          Number(a.quantity) - Number(a.returnedQuantity || 0) >=
            Number(ri.quantity),
      );
      if (!alloc) {
        toast.error(
          "Không tìm thấy phân bổ kho đủ số lượng để nhận hàng đổi trả",
        );
        return;
      }
      allocations.push({
        allocationId: alloc.id,
        quantity: Number(ri.quantity),
        disposition: "SELLABLE",
      });
    }
    void run(
      () =>
        receiveOrderExchange(ex.id, {
          allocations,
          note: notes[ex.id] || "Nhận hàng đổi trả, QC SELLABLE",
          idempotencyKey: crypto.randomUUID(),
        }),
      "Đã nhận hàng đổi trả vào kho",
    );
  };

  const eligible = ["DELIVERED", "COMPLETED"].includes(order.status);
  const items = order.items || [];
  const defaultVariant = variantId || items[0]?.variantId || "";

  return (
    <Card className="p-6 space-y-4 mb-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xl font-bold flex items-center gap-2">
          <Repeat className="h-5 w-5 text-primary" /> Đổi hàng
        </h2>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Tải lại
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Quy trình hai chiều: yêu cầu đổi gắn đơn gốc → duyệt tạo đơn thay thế
        liên kết → nhận hàng đổi trả vào kho → đơn thay thế giao xong tự hoàn tất.
      </p>

      {eligible && (
        <div className="rounded-lg border p-3 space-y-2">
          <p className="text-sm font-semibold">Tạo yêu cầu đổi hàng</p>
          <div className="flex flex-wrap gap-2 items-end">
            <select
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={defaultVariant}
              onChange={(e) => setVariantId(e.target.value)}
              aria-label="Sản phẩm cần đổi"
            >
              {items.map((i: any) => (
                <option key={i.variantId} value={i.variantId}>
                  {i.variant?.product?.name || i.variantId} · SL {i.quantity}
                </option>
              ))}
            </select>
            <Input
              type="number"
              min={1}
              max={items.find((i: any) => i.variantId === defaultVariant)?.quantity || 1}
              value={qty}
              onChange={(e) => setQty(Number(e.target.value))}
              className="w-20"
              aria-label="Số lượng đổi"
            />
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Lý do đổi hàng *"
              className="flex-1 min-w-48"
            />
            <Button onClick={createRequest} disabled={busy}>
              Tạo yêu cầu
            </Button>
          </div>
        </div>
      )}

      {!list.length ? (
        <p className="text-sm text-muted-foreground">Chưa có yêu cầu đổi hàng.</p>
      ) : (
        <div className="space-y-3">
          {list.map((ex) => (
            <div key={ex.id} className="rounded-lg border p-3 space-y-2 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">
                  {ex.code} · {ex.reason}
                </p>
                <Badge variant={ex.status === "COMPLETED" ? "success" : ex.status === "REJECTED" ? "destructive" : "secondary"}>
                  {STATUS[ex.status] || ex.status}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Đơn gốc: {ex.originalOrder?.code || ex.originalOrderId}
                {ex.replacementOrder
                  ? ` ↔ Đơn thay thế: ${ex.replacementOrder.code} (${ex.replacementOrder.status})`
                  : ""}
              </p>
              <p className="text-xs">
                Đổi trả:{" "}
                {(Array.isArray(ex.returnItems) ? ex.returnItems : [])
                  .map((i: any) => `${i.variantId} x${i.quantity}`)
                  .join(", ")}
                {" → "}
                Thay thế:{" "}
                {(Array.isArray(ex.replacementItems) ? ex.replacementItems : [])
                  .map((i: any) => `${i.variantId} x${i.quantity}`)
                  .join(", ")}
              </p>
              {ex.replacementOrder && (
                <a
                  className="text-xs font-semibold text-primary underline"
                  href={`/admin/orders/${ex.replacementOrder.id}`}
                >
                  Mở đơn thay thế {ex.replacementOrder.code}
                </a>
              )}
              {ex.status === "REQUESTED" && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => reviewOrderExchange(ex.id, { action: "approve" }),
                        "Đã duyệt đổi hàng và tạo đơn thay thế",
                      )
                    }
                  >
                    Duyệt & tạo đơn thay thế
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => reviewOrderExchange(ex.id, { action: "reject" }),
                        "Đã từ chối yêu cầu đổi hàng",
                      )
                    }
                  >
                    Từ chối
                  </Button>
                </div>
              )}
              {ex.status === "APPROVED" && (
                <div className="flex flex-wrap gap-2 items-center">
                  <Input
                    className="max-w-72"
                    placeholder="Ghi chú QC khi nhận hàng"
                    value={notes[ex.id] || ""}
                    onChange={(e) =>
                      setNotes((n) => ({ ...n, [ex.id]: e.target.value }))
                    }
                  />
                  <Button size="sm" disabled={busy} onClick={() => receive(ex)}>
                    Nhận hàng đổi trả vào kho
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
