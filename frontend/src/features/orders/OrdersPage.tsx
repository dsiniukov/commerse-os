import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { controlClass, filterControlClass } from "../../components/ui/Field";
import { Pagination } from "../../components/ui/Pagination";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/States";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { listOrders, queryKeys } from "../../lib/api/resources";
import type { OrderQuery } from "../../lib/api/types";
import { formatTimestamp } from "../../lib/format";
import { formatMoney } from "../../lib/money";

function readQuery(params: URLSearchParams): OrderQuery {
  return {
    page: Number(params.get("page") ?? "1") || 1,
    search: params.get("search") ?? "",
    status: params.get("status") ?? "",
    sort: params.get("sort") ?? "created_at",
    direction: params.get("direction") ?? "desc",
  };
}

export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const query = readQuery(params);
  const [searchDraft, setSearchDraft] = useState(query.search);
  const writtenSearch = useRef(query.search);

  useEffect(() => {
    if (query.search !== writtenSearch.current) {
      writtenSearch.current = query.search;
      setSearchDraft(query.search);
    }
  }, [query.search]);

  useEffect(() => {
    if (searchDraft === query.search) {
      return;
    }
    const handle = window.setTimeout(() => {
      writtenSearch.current = searchDraft;
      const next = new URLSearchParams(params);
      if (searchDraft) next.set("search", searchDraft);
      else next.delete("search");
      next.delete("page");
      setParams(next);
    }, 300);
    return () => window.clearTimeout(handle);
  }, [params, query.search, searchDraft, setParams]);

  const orders = useQuery({
    queryKey: queryKeys.orders(query),
    queryFn: ({ signal }) => listOrders(query, signal),
  });

  function update(partial: Partial<OrderQuery>) {
    const next = new URLSearchParams(params);
    const merged = { ...query, ...partial };
    if (merged.search) next.set("search", merged.search);
    else next.delete("search");
    if (merged.status) next.set("status", merged.status);
    else next.delete("status");
    if (merged.sort !== "created_at") next.set("sort", merged.sort);
    else next.delete("sort");
    if (merged.direction !== "desc") next.set("direction", merged.direction);
    else next.delete("direction");
    if (merged.page > 1) next.set("page", String(merged.page));
    else next.delete("page");
    setParams(next);
  }

  return (
    <section className="motion-enter space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-semibold" data-cy="page-title">Orders</h1>
          <p className="mt-2 text-sm text-muted">Track orders from submission to inventory settlement.</p>
        </div>
        <Link to="/orders/new" className="inline-flex min-h-11 items-center rounded-[8px] bg-primary px-4 text-sm font-medium text-white">
          New order
        </Link>
      </div>
      <div className="rounded-[12px] border border-line bg-surface">
        <div className="flex flex-wrap gap-2 border-b border-line p-4">
          <input
            className={`${controlClass} min-w-56 flex-1`}
            aria-label="Search order or customer"
            placeholder="Search order or customer"
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
          />
          <select className={filterControlClass} aria-label="Status" value={query.status} onChange={(event) => update({ status: event.target.value, page: 1 })}>
            <option value="">All statuses</option>
            <option value="PENDING">Pending</option>
            <option value="CONFIRMED">Confirmed</option>
            <option value="REJECTED">Rejected</option>
            <option value="FAILED">Failed</option>
          </select>
          <select
            className={filterControlClass}
            aria-label="Sort"
            value={`${query.sort}:${query.direction}`}
            onChange={(event) => {
              const [sort, direction] = event.target.value.split(":");
              update({ sort, direction, page: 1 });
            }}
          >
            <option value="created_at:desc">Newest</option>
            <option value="total_amount:desc">Total</option>
            <option value="customer_name:asc">Customer</option>
            <option value="order_number:desc">Order number</option>
          </select>
        </div>
        {orders.isLoading ? <div className="p-4"><LoadingState label="Loading orders" /></div> : null}
        {orders.isError ? <div className="p-4"><ErrorState message="Orders could not be loaded." onRetry={() => void orders.refetch()} /></div> : null}
        {orders.data && orders.data.items.length === 0 ? (
          <div className="p-4"><EmptyState title="No orders" body="No orders match these filters." /></div>
        ) : null}
        {orders.data && orders.data.items.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="text-[11px] tracking-wide text-muted uppercase">
                <tr>
                  <th className="px-4 py-3 font-medium">Order</th>
                  <th className="px-4 py-3 font-medium">Customer</th>
                  <th className="px-4 py-3 font-medium">Total</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Created</th>
                </tr>
              </thead>
              <tbody>
                {orders.data.items.map((order) => (
                  <tr key={order.id} className="border-t border-line">
                    <td className="px-4 py-3">
                      <Link className="font-medium text-accent" to={`/orders/${order.id}`}>{order.order_number}</Link>
                    </td>
                    <td className="px-4 py-3">{order.customer_name}</td>
                    <td className="px-4 py-3 tabular-nums">{formatMoney(order.total_amount)}</td>
                    <td className="px-4 py-3"><StatusBadge kind="order" value={order.status} /></td>
                    <td className="px-4 py-3 text-muted">{formatTimestamp(order.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {orders.data ? (
          <Pagination page={orders.data.page} pageSize={orders.data.page_size} total={orders.data.total} onPage={(page) => update({ page })} />
        ) : null}
      </div>
    </section>
  );
}
