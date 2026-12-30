"use client";
import { useEffect, useState } from "react";
import axiosClient from "@/lib/axiosClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { getErrorMessage } from "@/lib/utils";
import { Loader2 } from "lucide-react";

export default function RefundChannelsPage() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);

  const load = async () => {
    try {
      setLoading(true);
      const res: any = await axiosClient.get("/payment/refund-channels");
      setData(res?.data ?? res);
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được cấu hình"));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const toggle = async (c: any, enabled: boolean) => {
    setSaving(c.code);
    try {
      const res: any = await axiosClient.post(
        `/payment/refund-channels/${c.code}`,
        { enabled },
      );
      const next = res?.data ?? res;
      if (next?.channels) setData(next);
      toast.success(`${enabled ? "Đã bật" : "Đã tắt"} kênh ${c.code}`);
    } catch (e) {
      toast.error(getErrorMessage(e, "Không cập nhật được kênh hoàn tiền"));
    } finally {
      setSaving(null);
    }
  };

  if (loading)
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Cấu hình kênh hoàn tiền</h1>
        <p className="text-sm text-muted-foreground">
          {data?.note || "Trạng thái cấu hình các kênh hoàn tiền phía server."}
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {(data?.channels || []).map((c: any) => {
          const base = c.code === "WALLET" || c.code === "MANUAL";
          return (
            <Card key={c.code}>
              <CardHeader>
                <CardTitle className="text-base flex items-center justify-between gap-2">
                  <span>{c.name}</span>
                  <span
                    className={`text-xs rounded-full px-2 py-0.5 border ${
                      c.enabled && c.ready
                        ? "text-emerald-700 border-emerald-300"
                        : c.enabled
                          ? "text-amber-700 border-amber-300"
                          : "text-muted-foreground"
                    }`}
                  >
                    {c.enabled
                      ? c.ready
                        ? "Đang bật"
                        : "Thiếu cấu hình"
                      : "Đang tắt"}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="text-sm space-y-3">
                <p className="text-muted-foreground">{c.detail}</p>
                <p className="font-mono text-xs text-muted-foreground">
                  Mã kênh: {c.code} · enabled={String(!!c.enabled)} · ready=
                  {String(!!c.ready)} · nguồn={c.source || "env"}
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant={c.enabled ? "outline" : "default"}
                    disabled={saving === c.code || base || (!c.ready && !c.enabled)}
                    onClick={() => void toggle(c, !c.enabled)}
                  >
                    {saving === c.code && (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    )}
                    {c.enabled ? "Tắt kênh" : "Bật kênh"}
                  </Button>
                  {!c.ready && !base && (
                    <span className="text-xs text-amber-700">
                      Cần đủ credentials trong env trước khi bật
                    </span>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
      <Card>
        <CardContent className="pt-5 text-xs text-muted-foreground space-y-1">
          <p>
            Bật/tắt runtime được lưu trong Settings và có hiệu lực ngay, không
            cần restart; credentials vẫn đọc từ biến môi trường server.
          </p>
          <p>
            Biến môi trường: SEPAY_REFUND_ENABLED, SEPAY_API_TOKEN,
            SEPAY_BANK_ACCOUNT_ID; VNPAY_REFUND_ENABLED, VNPAY_TMN_CODE,
            VNPAY_HASH_SECRET; MOMO_REFUND_ENABLED, MOMO_PARTNER_CODE,
            MOMO_ACCESS_KEY, MOMO_SECRET_KEY.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
