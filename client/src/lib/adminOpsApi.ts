import axiosClient from "./axiosClient";

const unwrap = (res: any) => res?.data?.data ?? res?.data ?? res;
const asList = (res: any) => {
  const d = unwrap(res);
  return Array.isArray(d) ? d : [];
};

export async function fetchAdminExchanges(status?: string) {
  const res = await axiosClient.get(
    `/orders/exchanges/admin/list${status && status !== "ALL" ? `?status=${encodeURIComponent(status)}` : ""}`,
  );
  return asList(res);
}
export async function reviewAdminExchange(
  id: string,
  dto: { action: "approve" | "reject"; note?: string },
) {
  const res = await axiosClient.post(`/orders/exchanges/${id}/review`, dto);
  return unwrap(res);
}

export async function fetchAllRefunds(status?: string, search?: string) {
  const q = new URLSearchParams();
  if (status && status !== "ALL") q.set("status", status);
  if (search?.trim()) q.set("search", search.trim());
  const res = await axiosClient.get(
    `/orders/refund-requests/all${q.toString() ? `?${q.toString()}` : ""}`,
  );
  return asList(res);
}

export async function fetchAdminEInvoices(status?: string) {
  const res = await axiosClient.get(
    `/orders/einvoices/admin/list${status && status !== "ALL" ? `?status=${encodeURIComponent(status)}` : ""}`,
  );
  return asList(res);
}

export async function fetchPayablesSummary(params?: {
  search?: string;
  onlyDebt?: boolean;
}) {
  const q = new URLSearchParams();
  if (params?.search?.trim()) q.set("search", params.search.trim());
  if (params?.onlyDebt) q.set("onlyDebt", "true");
  const res = await axiosClient.get(
    `/inventory/payables/summary${q.toString() ? `?${q.toString()}` : ""}`,
  );
  return unwrap(res) as {
    suppliers: Array<{
      id: string;
      name: string;
      code: string;
      balance: number;
      entries: number;
      lastEntryAt: string | null;
    }>;
    totalOutstanding: number;
    total: number;
  };
}
export async function exportAllPayablesCsv(): Promise<Blob> {
  const res: any = await axiosClient.get(`/inventory/payables/export`, {
    responseType: "blob",
  });
  return res instanceof Blob ? res : new Blob([res], { type: "text/csv" });
}

export async function fetchCodRemittances(params?: {
  search?: string;
  from?: string;
  to?: string;
  status?: string;
}) {
  const q = new URLSearchParams();
  if (params?.search?.trim()) q.set("search", params.search.trim());
  if (params?.from) q.set("from", params.from);
  if (params?.to) q.set("to", params.to);
  if (params?.status && params.status !== "ALL") q.set("status", params.status);
  const res = await axiosClient.get(
    `/payment/cod-remittances${q.toString() ? `?${q.toString()}` : ""}`,
  );
  return asList(res);
}
export async function reverseCodRemittance(id: string, reason: string) {
  const res = await axiosClient.post(`/payment/cod-remittances/${id}/reverse`, {
    reason,
  });
  return unwrap(res);
}

export interface ShippingDimItem {
  id: string;
  sku: string;
  price: number;
  stock: number;
  weightGrams: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  product: {
    id: string;
    name: string;
    slug: string;
    category: { id: string; name: string; slug: string } | null;
  };
}
export async function fetchShippingDimensionsAdmin(params?: {
  search?: string;
  categoryId?: string;
  missing?: boolean;
  page?: number;
  limit?: number;
}) {
  const q = new URLSearchParams();
  if (params?.search?.trim()) q.set("search", params.search.trim());
  if (params?.categoryId) q.set("categoryId", params.categoryId);
  if (params?.missing) q.set("missing", "true");
  q.set("page", String(params?.page || 1));
  q.set("limit", String(params?.limit || 30));
  const res = await axiosClient.get(
    `/products/shipping-dimensions/admin?${q.toString()}`,
  );
  return unwrap(res) as {
    items: ShippingDimItem[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    categories: Array<{ id: string; name: string; slug: string }>;
  };
}
export async function bulkUpdateShippingDimensions(
  items: Array<{
    id: string;
    weightGrams: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
  }>,
) {
  const res = await axiosClient.put(
    `/products/shipping-dimensions/admin/bulk`,
    { items },
  );
  return unwrap(res);
}

export async function fetchAdminNotifications() {
  const res = await axiosClient.get(`/admin/notifications`);
  return unwrap(res) as {
    total: number;
    items: Array<{
      id: string;
      type: string;
      severity: string;
      title: string;
      message: string;
      count: number;
      link: string;
    }>;
    generatedAt: string;
  };
}
