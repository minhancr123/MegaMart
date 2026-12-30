"use client";
import { useState } from "react";
import { fetchInvoice, issueEInvoice } from "@/lib/orderApi";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Printer, Download, FileCheck2 } from "lucide-react";

export function InvoiceActions({
  orderId,
  canIssueEInvoice = false,
}: {
  orderId: string;
  canIssueEInvoice?: boolean;
}) {
  const [loading, setLoading] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const issue = async () => {
    setIssuing(true);
    try {
      const inv = await issueEInvoice(orderId);
      toast.success(
        `Đã phát hành hóa đơn điện tử ${inv?.invoiceNumber || ""} · mã xác thực ${inv?.taxAuthorityCode || ""}`,
      );
    } catch (e: any) {
      toast.error(e?.message || "Không phát hành được hóa đơn điện tử");
    } finally {
      setIssuing(false);
    }
  };
  const load = async () => {
    setLoading(true);
    try {
      return await fetchInvoice(orderId);
    } catch (e: any) {
      toast.error(e?.message || "Không tải được hóa đơn");
      return null;
    } finally {
      setLoading(false);
    }
  };
  const print = async () => {
    const inv = await load();
    if (!inv) return;
    const w = window.open("", "_blank", "noopener,noreferrer");
    if (!w) {
      toast.error("Trình duyệt chặn cửa sổ in");
      return;
    }
    const money = (n: number) =>
      Number(n || 0).toLocaleString("vi-VN") + "đ";
    const rows = (inv.lines || [])
      .map(
        (l: any) => `<tr>
          <td>${l.name}${l.sku ? ` (${l.sku})` : ""}</td>
          <td style="text-align:right">${l.quantity}</td>
          <td style="text-align:right">${money(l.unitPrice)}</td>
          <td style="text-align:right">${money(l.discountAllocated)}</td>
          <td style="text-align:right">${l.taxRate}%</td>
          <td style="text-align:right">${money(l.taxAmount)}</td>
        </tr>`,
      )
      .join("");
    w.document.write(`<!doctype html><html lang="vi"><head><meta charset="utf-8"/>
      <title>${inv.invoiceNumber}</title>
      <style>body{font-family:Arial,sans-serif;padding:32px;color:#111}table{width:100%;border-collapse:collapse;margin-top:16px}td,th{border:1px solid #ddd;padding:6px;font-size:13px}h1{font-size:20px}.muted{color:#666;font-size:12px}</style>
      </head><body>
      <h1>${inv.seller?.name || "MegaMart"}</h1>
      <p class="muted">${inv.seller?.address || ""} ${inv.seller?.phone ? "· " + inv.seller.phone : ""} ${inv.seller?.taxCode ? "· MST: " + inv.seller.taxCode : ""}</p>
      <h2>HÓA ĐƠN ${inv.invoiceNumber}</h2>
      <p class="muted">Ngày: ${new Date(inv.issuedAt).toLocaleString("vi-VN")} · Đơn: ${inv.orderCode}</p>
      <p><b>Khách hàng:</b> ${inv.buyer?.name || ""} · ${inv.buyer?.phone || ""} · ${inv.buyer?.address || ""}</p>
      <table><thead><tr><th>Sản phẩm</th><th>SL</th><th>Đơn giá</th><th>Giảm</th><th>VAT</th><th>Tiền thuế</th></tr></thead><tbody>${rows}</tbody></table>
      <p style="margin-top:16px">Tạm tính: <b>${money(inv.summary.subtotal)}</b> · Giảm: <b>${money(inv.summary.discountTotal)}</b> · VAT: <b>${money(inv.summary.taxTotal)}</b> · Ship: <b>${money(inv.summary.shippingFee)}</b> · <b>Tổng: ${money(inv.summary.total)}</b></p>
      <p class="muted">${inv.legalNote || ""}</p>
      <script>window.onload=()=>window.print()</script>
      </body></html>`);
    w.document.close();
  };
  const downloadJson = async () => {
    const inv = await load();
    if (!inv) return;
    const blob = new Blob([JSON.stringify(inv, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${inv.invoiceNumber || "invoice"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="flex gap-2">
      <Button type="button" variant="outline" size="sm" onClick={print} disabled={loading}>
        <Printer className="mr-1.5 h-4 w-4" />
        {loading ? "Đang tải..." : "In hóa đơn"}
      </Button>
      <Button type="button" variant="outline" size="sm" onClick={downloadJson} disabled={loading}>
        <Download className="mr-1.5 h-4 w-4" />
        Tải JSON
      </Button>
      {canIssueEInvoice && (
        <Button type="button" variant="outline" size="sm" onClick={issue} disabled={issuing}>
          <FileCheck2 className="mr-1.5 h-4 w-4" />
          {issuing ? "Đang phát hành..." : "Xuất HĐĐT"}
        </Button>
      )}
    </div>
  );
}
