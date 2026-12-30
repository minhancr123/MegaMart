import axiosClient from './axiosClient';

interface OrderItem {
    variant?: {
        product?: {
            id: string;
            name: string;
        };
    };
    quantity: number;
    price: number;
}

interface Order {
    id: string;
    total: number;
    status: string;
    items?: OrderItem[];
    userId?: string;
    createdAt?: string;
    updatedAt?: string;
}

type OrderCreateData = Omit<Order, 'id' | 'createdAt' | 'updatedAt'>;

export const createOrder = async (payload: OrderCreateData) => {
  try {
    const res = await axiosClient.post('/orders', payload);
    return res;
  } catch (error: unknown) {
    console.error('Create order error:', error);
    throw error;
  }
};

export const fetchOrders = async () => {
  try {
    const res = await axiosClient.get('/orders');
    return res;
  } catch (error: unknown) {
    console.error('Fetch orders error:', error);
    throw error;
  }
};

export const fetchOrdersByUser = async (userId: string) => {
  try {
    const res = await axiosClient.get(`/orders/user/${userId}`);
    console.log("fetchOrdersByUser response:", res);
    
    // Interceptor đã transform response:
    // Backend: { success: true, data: [...], message: "..." }
    // Interceptor returns: nested (array) ?? root (object)
    // Vì data là array, interceptor sẽ return array trực tiếp
    
    // Nếu res là array -> return luôn
    if (Array.isArray(res)) {
      console.log("Response is array:", res);
      return res;
    }
    
    // Nếu res là object với data property
    if (res?.data && Array.isArray(res.data)) {
      console.log("Response has data array:", res.data);
      return res.data;
    }
    
    // Fallback
    console.log("Fallback to empty array");
    return [];
  } catch (error: unknown) {
    console.error('Fetch orders by user error:', error);
    throw error;
  }
};

export const fetchOrderById = async (orderId: string) => {
  try {
    const res = await axiosClient.get(`/orders/${orderId}`);
    console.log("fetchOrderById response:", res);
    
    // Interceptor transform - có thể return object trực tiếp hoặc có wrapper
    // Nếu res có id property -> đó là order object
    if ((res as { id?: string })?.id) {
      return res;
    }
    
    // Nếu có data property
    if ((res as { data?: unknown })?.data && typeof (res as { data?: unknown }).data === 'object') {
      return (res as { data?: Order }).data;
    }
    
    return res;
  } catch (error: unknown) {
    console.error('Fetch order by ID error:', error);
    throw error;
  }
};

export const fetchInvoice = async (orderId: string) => {
  const res: any = await axiosClient.get(`/orders/${orderId}/invoice`);
  return (res?.data ?? res) as any;
};

export const settleShipmentCod = async (
  orderId: string,
  shipmentId: string,
  amount: number,
  reference: string,
) => {
  const res: any = await axiosClient.post(
    `/payment/order/${orderId}/shipments/${shipmentId}/settle-cod`,
    { amount, reference },
  );
  return res?.data ?? res;
};

export const cancelOrder = async (orderId: string) => {
  try {
    const res = await axiosClient.delete(`/orders/${orderId}`);
    return res;
  } catch (error: unknown) {
    console.error('Cancel order error:', error);
    throw error;
  }
};

export const confirmReceipt = async (orderId: string) => {
  try {
    const res = await axiosClient.post(`/orders/${orderId}/confirm-receipt`, {});
    return res;
  } catch (error: unknown) {
    console.error('Confirm receipt error:', error);
    throw error;
  }
};

export const updateOrderPaymentMethod = async (orderId: string, paymentMethod: string) => {
  try {
    const res = await axiosClient.patch(`/orders/${orderId}/payment-method`, {
      paymentMethod
    });
    return res;
  } catch (error: unknown) {
    console.error('Update payment method error:', error);
    throw error;
  }
};

// ===== Đổi hàng hai chiều =====
export const listOrderExchanges = async (orderId: string): Promise<any[]> => {
  const res: any = await axiosClient.get(`/orders/${orderId}/exchanges`);
  const data = res?.data ?? res;
  return Array.isArray(data) ? data : [];
};

export const createOrderExchange = async (
  orderId: string,
  dto: {
    reason: string;
    note?: string;
    returnItems: Array<{ variantId: string; quantity: number }>;
    replacementItems?: Array<{ variantId: string; quantity: number }>;
    idempotencyKey?: string;
  },
) => {
  const payload = {
    ...dto,
    replacementItems: dto.replacementItems?.length
      ? dto.replacementItems
      : dto.returnItems,
  };
  const res: any = await axiosClient.post(`/orders/${orderId}/exchanges`, payload);
  return res?.data ?? res;
};

export const reviewOrderExchange = async (
  exchangeId: string,
  dto: { action: "approve" | "reject"; note?: string },
) => {
  const res: any = await axiosClient.post(
    `/orders/exchanges/${exchangeId}/review`,
    dto,
  );
  return res?.data ?? res;
};

export const receiveOrderExchange = async (
  exchangeId: string,
  dto: {
    allocations: Array<{
      allocationId: string;
      quantity: number;
      disposition: "SELLABLE" | "DAMAGED";
      serials?: string[];
    }>;
    note?: string;
    idempotencyKey: string;
  },
) => {
  const res: any = await axiosClient.post(
    `/orders/exchanges/${exchangeId}/receive`,
    dto,
  );
  return res?.data ?? res;
};

// ===== Hóa đơn điện tử =====
export const issueEInvoice = async (orderId: string) => {
  const res: any = await axiosClient.post(`/orders/${orderId}/einvoice/issue`, {});
  return res?.data ?? res;
};

export const fetchEInvoice = async (orderId: string) => {
  const res: any = await axiosClient.get(`/orders/${orderId}/einvoice`);
  return res?.data ?? res;
};

// ===== Đối soát COD gộp =====
export const createCodRemittance = async (dto: {
  reference: string;
  amount: number;
  shipmentIds?: string[];
  orderId?: string;
  note?: string;
}) => {
  const res: any = await axiosClient.post("/payment/cod-remittances", dto);
  return res?.data ?? res;
};

export const listCodRemittances = async (): Promise<any[]> => {
  const res: any = await axiosClient.get("/payment/cod-remittances");
  const data = res?.data ?? res;
  return Array.isArray(data) ? data : [];
};
