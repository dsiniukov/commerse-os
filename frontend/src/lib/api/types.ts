export type Page<T> = {
  items: T[];
  page: number;
  page_size: number;
  total: number;
};

export type StockStatus = "in_stock" | "low_stock" | "out_of_stock";
export type OrderStatus = "PENDING" | "CONFIRMED" | "REJECTED" | "FAILED";
export type DispatchStatus = "confirmed" | "failed" | "uncertain" | "not_dispatched";

export type Product = {
  id: string;
  sku: string;
  name: string;
  category: string;
  price: string;
  stock_quantity: number;
  stock_status: StockStatus;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type InventoryMovement = {
  id: string;
  product_id: string;
  order_id: string | null;
  quantity_delta: number;
  reason: string;
  created_at: string;
};

export type OrderSummary = {
  id: string;
  order_number: string;
  customer_name: string;
  status: OrderStatus;
  total_amount: string;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
};

export type OrderItem = {
  id: string;
  product_id: string;
  sku: string;
  name: string;
  quantity: number;
  unit_price: string;
};

export type OrderEvent = {
  id: string;
  event_type: string;
  details: Record<string, unknown>;
  created_at: string;
};

export type Order = OrderSummary & {
  idempotency_key: string;
  dispatch: {
    status: DispatchStatus;
    attempt: number;
    detail: string | null;
  };
  items: OrderItem[];
  events: OrderEvent[];
};

export type DailyConfirmed = {
  date: string;
  value: string;
  order_count: number;
};

export type DashboardSummary = {
  confirmed_order_value_30d: string;
  total_orders_30d: number;
  active_product_count: number;
  low_stock_product_count: number;
  daily_confirmed: DailyConfirmed[];
  status_distribution: Record<string, number>;
  recent_orders: OrderSummary[];
  low_stock_products: Product[];
};

export type ActivityItem = {
  id: string;
  order_id: string;
  order_number: string;
  event_type: string;
  details: Record<string, unknown>;
  created_at: string;
};

export type ProductQuery = {
  page: number;
  search: string;
  category: string;
  stockStatus: string;
  includeArchived: boolean;
  sort: string;
  direction: string;
};

export type OrderQuery = {
  page: number;
  search: string;
  status: string;
  sort: string;
  direction: string;
};
