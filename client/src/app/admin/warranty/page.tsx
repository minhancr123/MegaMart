"use client";
import { useState } from "react";
import axiosClient from "@/lib/axiosClient";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { getErrorMessage } from "@/lib/utils";
import { Search } from "lucide-react";

export default function WarrantyLookupPage() {
  const [serial, setSerial] = useState("");
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const search = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!serial.trim()) return;
    setLoading(true);
    setNotFound(false);
    setResult(null);
    try {
      const res: any = await axiosClient.get(
        `/orders/serial/${encodeURIComponent(serial.trim())}`,
      );
      const data = res?.data ?? res;
      if (!data?.serial) {
        setNotFound(true);
        return;
      }
      setResult(data);
    } catch (err) {
      setNotFound(true);
      toast.error(getErrorMessage(err, "Không tìm thấy serial"));
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold">Tra cứu bảo hành theo serial</h1>
        <p className="text-sm text-muted-foreground">
          Nhập số serial đã bán để xem đơn hàng, ngày bán và thời hạn bảo hành.
        </p>
      </div>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={search} className="flex gap-2">
            <Input
              value={serial}
              onChange={(e) => setSerial(e.target.value)}
              placeholder="Nhập số serial..."
              aria-label="Số serial"
            />
            <Button type="submit" disabled={loading}>
              <Search className="h-4 w-4 mr-1.5" />
              {loading ? "Đang tìm..." : "Tra cứu"}
            </Button>
          </form>
        </CardContent>
      </Card>
      {notFound && (
        <Card><CardContent className="pt-6 text-sm text-muted-foreground">Không tìm thấy serial này hoặc không có quyền xem.</CardContent></Card>
      )}
      {result && (
        <Card>
          <CardHeader><CardTitle className="text-base">Serial {result.serial}</CardTitle></CardHeader>
          <CardContent className="grid gap-2 text-sm sm:grid-cols-2">
            <p><span className="text-muted-foreground">Trạng thái:</span> <strong>{result.status}</strong></p>
            <p><span className="text-muted-foreground">Sản phẩm:</span> {result.product?.name || "-"}</p>
            <p><span className="text-muted-foreground">SKU:</span> {result.sku}</p>
            <p><span className="text-muted-foreground">Đơn hàng:</span> {result.orderCode || "-"}</p>
            <p><span className="text-muted-foreground">Ngày bán:</span> {result.soldAt ? new Date(result.soldAt).toLocaleString("vi-VN") : "-"}</p>
            <p><span className="text-muted-foreground">Hết bảo hành:</span> {result.warrantyUntil ? new Date(result.warrantyUntil).toLocaleDateString("vi-VN") : "-"}</p>
            <p className="sm:col-span-2">
              <span className="text-muted-foreground">Bảo hành:</span>{" "}
              <strong className={result.warrantyActive ? "text-emerald-700" : "text-red-600"}>
                {result.warrantyActive ? "Còn hiệu lực" : "Hết hạn / không có bảo hành"}
              </strong>
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
