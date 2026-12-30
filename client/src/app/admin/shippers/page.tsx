"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Bike,
  Loader2,
  Pencil,
  Phone,
  Plus,
  Power,
  RefreshCw,
  Truck,
} from "lucide-react";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { AdminEmptyState } from "@/components/admin/AdminEmptyState";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getErrorMessage } from "@/lib/utils";
import {
  fetchShippers,
  createShipperAccount,
  updateShipperProfile,
  type ShipperItem,
} from "@/lib/shipperApi";

const emptyCreate = {
  email: "",
  password: "",
  name: "",
  phone: "",
  vehiclePlate: "",
  isActive: true,
};
const emptyEdit = {
  id: "",
  name: "",
  email: "",
  phone: "",
  vehiclePlate: "",
  isActive: true,
};

export default function AdminShippersPage() {
  const [shippers, setShippers] = useState<ShipperItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState(emptyCreate);

  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState(emptyEdit);

  const load = async () => {
    setLoading(true);
    try {
      setShippers(await fetchShippers());
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tải được danh sách shipper"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openCreate = () => {
    setCreateForm(emptyCreate);
    setCreateOpen(true);
  };

  const openEdit = (s: ShipperItem) => {
    setEditForm({
      id: s.id,
      name: s.name || "",
      email: s.email || "",
      phone: s.phone || "",
      vehiclePlate: s.vehiclePlate || "",
      isActive: s.isActive,
    });
    setEditOpen(true);
  };

  const handleCreate = async () => {
    if (!createForm.email.trim() || createForm.password.length < 6) {
      toast.error("Email và mật khẩu (≥ 6 ký tự) là bắt buộc");
      return;
    }
    if (!createForm.phone.trim() || !createForm.vehiclePlate.trim()) {
      toast.error("Số điện thoại và biển số xe là bắt buộc");
      return;
    }
    setSaving(true);
    try {
      await createShipperAccount({
        email: createForm.email.trim(),
        password: createForm.password,
        name: createForm.name.trim() || undefined,
        phone: createForm.phone.trim(),
        vehiclePlate: createForm.vehiclePlate.trim(),
        isActive: createForm.isActive,
      });
      toast.success("Đã tạo tài khoản shipper");
      setCreateOpen(false);
      await load();
    } catch (e) {
      toast.error(getErrorMessage(e, "Không tạo được shipper"));
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = async () => {
    if (!editForm.phone.trim() || !editForm.vehiclePlate.trim()) {
      toast.error("Số điện thoại và biển số xe là bắt buộc");
      return;
    }
    setSaving(true);
    try {
      await updateShipperProfile(editForm.id, {
        name: editForm.name.trim() || undefined,
        phone: editForm.phone.trim(),
        vehiclePlate: editForm.vehiclePlate.trim(),
        isActive: editForm.isActive,
      });
      toast.success("Đã cập nhật hồ sơ shipper");
      setEditOpen(false);
      await load();
    } catch (e) {
      toast.error(getErrorMessage(e, "Không cập nhật được shipper"));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (s: ShipperItem) => {
    if (!s.hasProfile || !s.phone || !s.vehiclePlate) {
      openEdit(s);
      toast.info("Bổ sung SĐT và biển số để kích hoạt shipper");
      return;
    }
    setTogglingId(s.id);
    try {
      await updateShipperProfile(s.id, {
        phone: s.phone,
        vehiclePlate: s.vehiclePlate,
        name: s.name,
        isActive: !s.isActive,
      });
      toast.success(
        !s.isActive
          ? `Đã kích hoạt shipper ${s.name}`
          : `Đã tạm ngưng shipper ${s.name}`,
      );
      await load();
    } catch (e) {
      toast.error(getErrorMessage(e, "Không đổi được trạng thái shipper"));
    } finally {
      setTogglingId(null);
    }
  };

  const activeCount = shippers.filter((s) => s.isActive).length;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Shipper giao hàng"
        description={`Hồ sơ, trạng thái hoạt động và tải đơn của nhân viên giao hàng (${activeCount}/${shippers.length} đang hoạt động)`}
        actions={
          <div className="flex gap-2">
            <Button variant="outline" onClick={load} disabled={loading}>
              <RefreshCw
                className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`}
              />
              Tải lại
            </Button>
            <Button onClick={openCreate}>
              <Plus className="mr-2 h-4 w-4" />
              Thêm shipper
            </Button>
          </div>
        }
      />

      {loading ? (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Đang tải shipper...
        </div>
      ) : shippers.length === 0 ? (
        <Card className="p-0">
          <AdminEmptyState
            icon={Bike}
            title="Chưa có shipper"
            description="Tạo tài khoản shipper để phân công đơn giao hàng."
            action={
              <Button onClick={openCreate}>
                <Plus className="mr-2 h-4 w-4" /> Thêm shipper
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {shippers.map((s) => (
            <Card key={s.id} className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <Truck className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="font-bold truncate">{s.name}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {s.email}
                    </p>
                  </div>
                </div>
                <Badge variant={s.isActive ? "success" : "secondary"}>
                  {s.isActive ? "Đang hoạt động" : "Tạm nghỉ"}
                </Badge>
              </div>

              <div className="space-y-1.5 text-sm">
                <p className="flex items-center gap-2 text-muted-foreground">
                  <Phone className="h-3.5 w-3.5" />
                  {s.phone || "Chưa có SĐT"}
                </p>
                <p className="flex items-center gap-2 text-muted-foreground">
                  <Bike className="h-3.5 w-3.5" />
                  {s.vehiclePlate || "Chưa có biển số"}
                </p>
                <p className="text-xs text-muted-foreground">
                  Đơn đang phụ trách:{" "}
                  <strong className="text-foreground">{s.activeOrders || 0}</strong>
                </p>
              </div>

              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={() => openEdit(s)}
                >
                  <Pencil className="mr-1.5 h-3.5 w-3.5" />
                  Sửa hồ sơ
                </Button>
                <Button
                  variant={s.isActive ? "outline" : "default"}
                  size="sm"
                  className="flex-1"
                  disabled={togglingId === s.id}
                  onClick={() => toggleActive(s)}
                >
                  {togglingId === s.id ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Power className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {s.isActive ? "Tạm ngưng" : "Kích hoạt"}
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Thêm shipper</DialogTitle>
            <DialogDescription>
              Tài khoản này đăng nhập tại cổng /shipper để nhận và giao đơn.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-2">
              <Label htmlFor="shipper-name">Họ tên</Label>
              <Input
                id="shipper-name"
                placeholder="Nguyễn Văn Giao"
                value={createForm.name}
                onChange={(e) =>
                  setCreateForm({ ...createForm, name: e.target.value })
                }
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="shipper-email">Email đăng nhập *</Label>
              <Input
                id="shipper-email"
                type="email"
                placeholder="shipper@megamart.vn"
                value={createForm.email}
                onChange={(e) =>
                  setCreateForm({ ...createForm, email: e.target.value })
                }
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="shipper-password">Mật khẩu * (≥ 6 ký tự)</Label>
              <Input
                id="shipper-password"
                type="text"
                placeholder="Mật khẩu tạm"
                value={createForm.password}
                onChange={(e) =>
                  setCreateForm({ ...createForm, password: e.target.value })
                }
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="shipper-phone">Số điện thoại *</Label>
                <Input
                  id="shipper-phone"
                  placeholder="0901234567"
                  value={createForm.phone}
                  onChange={(e) =>
                    setCreateForm({ ...createForm, phone: e.target.value })
                  }
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="shipper-plate">Biển số xe *</Label>
                <Input
                  id="shipper-plate"
                  placeholder="29A-12345"
                  value={createForm.vehiclePlate}
                  onChange={(e) =>
                    setCreateForm({ ...createForm, vehiclePlate: e.target.value })
                  }
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={createForm.isActive}
                onChange={(e) =>
                  setCreateForm({ ...createForm, isActive: e.target.checked })
                }
              />
              Kích hoạt ngay để có thể nhận đơn
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Hủy
            </Button>
            <Button onClick={handleCreate} disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Tạo shipper
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Sửa hồ sơ shipper</DialogTitle>
            <DialogDescription>{editForm.email}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-2">
              <Label htmlFor="edit-shipper-name">Họ tên</Label>
              <Input
                id="edit-shipper-name"
                value={editForm.name}
                onChange={(e) =>
                  setEditForm({ ...editForm, name: e.target.value })
                }
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="edit-shipper-phone">Số điện thoại *</Label>
                <Input
                  id="edit-shipper-phone"
                  value={editForm.phone}
                  onChange={(e) =>
                    setEditForm({ ...editForm, phone: e.target.value })
                  }
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="edit-shipper-plate">Biển số xe *</Label>
                <Input
                  id="edit-shipper-plate"
                  value={editForm.vehiclePlate}
                  onChange={(e) =>
                    setEditForm({ ...editForm, vehiclePlate: e.target.value })
                  }
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={editForm.isActive}
                onChange={(e) =>
                  setEditForm({ ...editForm, isActive: e.target.checked })
                }
              />
              Đang hoạt động (có thể nhận đơn)
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              Hủy
            </Button>
            <Button onClick={handleEdit} disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Lưu thay đổi
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
