import { api, queryString } from "./client";
import type {
  ActivityItem,
  DashboardSummary,
  InventoryMovement,
  Order,
  OrderQuery,
  OrderSummary,
  Page,
  Product,
  ProductQuery,
} from "./types";

export const queryKeys = {
  dashboard: ["dashboard"] as const,
  products: (query: ProductQuery) => ["products", query] as const,
  categories: ["product-categories"] as const,
  product: (id: string) => ["product", id] as const,
  movements: (id: string) => ["movements", id] as const,
  orders: (query: OrderQuery) => ["orders", query] as const,
  order: (id: string) => ["order", id] as const,
  activity: (query: { page: number; eventType: string; orderId: string }) =>
    ["activity", query] as const,
};

export function listProducts(query: ProductQuery, signal?: AbortSignal) {
  return api<Page<Product>>(
    `/api/v1/products${queryString({
      page: query.page,
      page_size: 20,
      search: query.search || undefined,
      category: query.category || undefined,
      stock_status: query.stockStatus || undefined,
      include_archived: query.includeArchived || undefined,
      sort: query.sort,
      direction: query.direction,
    })}`,
    { signal },
  );
}

export function listCategories(signal?: AbortSignal) {
  return api<string[]>("/api/v1/products/categories", { signal });
}

export function createProduct(body: {
  sku: string;
  name: string;
  category: string;
  price: string;
  stock_quantity: number;
}) {
  return api<Product>("/api/v1/products", { method: "POST", body: JSON.stringify(body) });
}

export function updateProduct(
  id: string,
  body: { sku?: string; name?: string; category?: string; price?: string },
) {
  return api<Product>(`/api/v1/products/${id}`, { method: "PATCH", body: JSON.stringify(body) });
}

export function archiveProduct(id: string) {
  return api<Product>(`/api/v1/products/${id}/archive`, { method: "POST" });
}

export function adjustInventory(id: string, quantityDelta: number, reason: string) {
  return api<Product>(`/api/v1/products/${id}/inventory-adjustments`, {
    method: "POST",
    body: JSON.stringify({ quantity_delta: quantityDelta, reason }),
  });
}

export function listMovements(id: string, signal?: AbortSignal) {
  return api<Page<InventoryMovement>>(
    `/api/v1/products/${id}/inventory-movements${queryString({ page_size: 20 })}`,
    { signal },
  );
}

export function searchActiveProducts(search: string, signal?: AbortSignal) {
  return api<Page<Product>>(
    `/api/v1/products${queryString({
      search: search || undefined,
      page_size: 8,
      sort: "name",
      direction: "asc",
    })}`,
    { signal },
  );
}

export function listOrders(query: OrderQuery, signal?: AbortSignal) {
  return api<Page<OrderSummary>>(
    `/api/v1/orders${queryString({
      page: query.page,
      page_size: 20,
      search: query.search || undefined,
      status: query.status || undefined,
      sort: query.sort,
      direction: query.direction,
    })}`,
    { signal },
  );
}

export function getOrder(id: string, signal?: AbortSignal) {
  return api<Order>(`/api/v1/orders/${id}`, { signal });
}

export function createOrder(body: {
  idempotency_key: string;
  customer_name: string;
  items: Array<{ product_id: string; quantity: number }>;
}) {
  return api<Order>("/api/v1/orders", { method: "POST", body: JSON.stringify(body) });
}

export function retryOrder(id: string) {
  return api<Order>(`/api/v1/orders/${id}/retry`, { method: "POST" });
}

export function getDashboard(signal?: AbortSignal) {
  return api<DashboardSummary>("/api/v1/dashboard/summary", { signal });
}

export function listActivity(
  query: { page: number; eventType: string; orderId: string },
  signal?: AbortSignal,
) {
  return api<Page<ActivityItem>>(
    `/api/v1/activity${queryString({
      page: query.page,
      page_size: 20,
      event_type: query.eventType || undefined,
      order_id: query.orderId || undefined,
    })}`,
    { signal },
  );
}
