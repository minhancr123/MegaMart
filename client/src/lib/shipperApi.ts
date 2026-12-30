import axiosClient from "./axiosClient";

export interface ShipperItem {
  id: string;
  name: string;
  email?: string;
  phone?: string | null;
  vehiclePlate?: string | null;
  avatarUrl?: string | null;
  isActive: boolean;
  hasProfile?: boolean;
  activeOrders?: number;
}

const unwrap = <T,>(res: any): T => (res && typeof res === "object" && "data" in res && !Array.isArray(res) && !("id" in res) ? res.data : res) as T;

/** Admin: danh sách tài khoản SHIPPER kèm hồ sơ và số đơn đang phụ trách. */
export const fetchShippers = async (): Promise<ShipperItem[]> => {
  const res: any = await axiosClient.get("/shippers");
  const data = Array.isArray(res)
    ? res
    : Array.isArray(res?.data)
      ? res.data
      : [];
  return data as ShipperItem[];
};

/** Admin: tạo tài khoản shipper kèm hồ sơ hoạt động. */
export const createShipperAccount = async (dto: {
  email: string;
  password: string;
  name?: string;
  phone: string;
  vehiclePlate: string;
  isActive?: boolean;
}): Promise<ShipperItem> => {
  const res: any = await axiosClient.post("/shippers", dto);
  return unwrap<ShipperItem>(res);
};

/** Admin: cập nhật hồ sơ / trạng thái hoạt động shipper. */
export const updateShipperProfile = async (
  userId: string,
  dto: {
    phone: string;
    vehiclePlate: string;
    name?: string;
    isActive?: boolean;
    avatarUrl?: string;
  },
): Promise<any> => {
  const res: any = await axiosClient.put(`/shippers/${userId}/profile`, dto);
  return unwrap<any>(res);
};

/** Admin: phân công shipper cụ thể cho đơn. */
export const assignOrderShipper = async (
  orderId: string,
  shipperId: string,
): Promise<any> => {
  const res: any = await axiosClient.post(`/orders/${orderId}/assign-shipper`, {
    shipperId,
  });
  return unwrap<any>(res);
};
