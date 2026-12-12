import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Boxes, DollarSign, ShoppingCart } from "lucide-react";
import { Link } from "react-router-dom";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { Button } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/States";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { getDashboard, queryKeys } from "../../lib/api/resources";
import { orderStatusLabel } from "../../lib/format";
import { decimalToChartValue, formatMoney } from "../../lib/money";
import { pluralize } from "../../lib/validation";

function Kpi({
  label,
  value,
  hint,
  icon: Icon,
}: {
  label: string;
  value: string;
  hint: string;
  icon: typeof DollarSign;
}) {
  return (
    <article className="rounded-[12px] border border-line bg-surface p-5" data-cy="dashboard-kpi">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm text-muted">{label}</p>
        <Icon aria-hidden className="h-4 w-4 text-muted" />
      </div>
      <p className="mt-3 text-[28px] leading-tight font-semibold tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted">{hint}</p>
    </article>
  );
}

export function DashboardPage() {
  const queryClient = useQueryClient();
  const summary = useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: ({ signal }) => getDashboard(signal),
  });

  if (summary.isLoading) {
    return <LoadingState label="Loading overview" />;
  }
  if (summary.isError || !summary.data) {
    return <ErrorState message="The overview could not be loaded." onRetry={() => void summary.refetch()} />;
  }
  const data = summary.data;
  const chart = data.daily_confirmed.map((point) => ({
    date: point.date.slice(5),
    value: decimalToChartValue(point.value),
    label: formatMoney(point.value),
  }));
  const distribution = Object.entries(data.status_distribution);
  const distributionTotal = distribution.reduce((total, [, count]) => total + count, 0);

  return (
    <section className="motion-enter space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-semibold" data-cy="page-title">
            Overview
          </h1>
          <p className="mt-2 text-sm text-muted">Monitor order operations and inventory health.</p>
        </div>
        <div className="flex gap-2">
          <Button
            data-cy="dashboard-refresh"
            onClick={() => void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard })}
          >
            Refresh
          </Button>
          <Link to="/orders/new" className="inline-flex min-h-11 items-center rounded-[8px] bg-primary px-4 text-sm font-medium text-white">
            New order
          </Link>
        </div>
      </div>
      <p className="text-xs text-muted">
        Confirmed order value is not revenue. Dashboard figures can stay stale for up to 30 seconds when Redis holds a cached summary.
      </p>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Confirmed order value" value={formatMoney(data.confirmed_order_value_30d)} hint="Last 30 days" icon={DollarSign} />
        <Kpi label="Total orders" value={String(data.total_orders_30d)} hint="Last 30 days" icon={ShoppingCart} />
        <Kpi label="Active products" value={String(data.active_product_count)} hint="Current catalog" icon={Boxes} />
        <Kpi label="Low-stock products" value={String(data.low_stock_product_count)} hint="At or below threshold" icon={AlertTriangle} />
      </div>
      <div className="grid gap-4 xl:grid-cols-[1.8fr_1fr]">
        <article className="rounded-[12px] border border-line bg-surface p-5">
          <h2 className="text-base font-semibold">Confirmed order value</h2>
          <p className="text-xs text-muted">Last 30 days</p>
          <div className="mt-4 h-64">
            {chart.length === 0 ? (
              <p className="text-sm text-muted">No confirmed orders in this window.</p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chart}>
                  <CartesianGrid stroke="#2b394e" vertical={false} />
                  <XAxis dataKey="date" stroke="#a4b2c7" fontSize={12} />
                  <YAxis stroke="#a4b2c7" fontSize={12} tickFormatter={(value: number) => `$${Math.round(value).toLocaleString("en-US")}`} />
                  <Tooltip formatter={(_value, _name, item) => item.payload.label} />
                  <Line type="monotone" dataKey="value" name="Confirmed value" stroke="#60a5fa" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </article>
        <article className="rounded-[12px] border border-line bg-surface p-5">
          <h2 className="text-base font-semibold">Order status</h2>
          <p className="text-xs text-muted">{pluralize(distributionTotal, "order")} in 30 days</p>
          <ul className="mt-4 space-y-3">
            {distribution.map(([status, count]) => (
              <li key={status}>
                <div className="flex justify-between text-sm">
                  <span>{orderStatusLabel(status)}</span>
                  <span className="tabular-nums">{count}</span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-raised">
                  <div
                    className="h-1.5 rounded-full bg-accent"
                    style={{ width: `${distributionTotal === 0 ? 0 : (count / distributionTotal) * 100}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </article>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <article className="rounded-[12px] border border-line bg-surface">
          <div className="flex items-center justify-between px-5 py-4">
            <h2 className="text-base font-semibold">Recent orders</h2>
            <Link to="/orders" className="text-sm text-accent">View all</Link>
          </div>
          <ul>
            {data.recent_orders.length === 0 ? (
              <li className="px-5 pb-5 text-sm text-muted">No orders yet.</li>
            ) : (
              data.recent_orders.map((order) => (
                <li key={order.id} className="flex items-center justify-between gap-3 border-t border-line px-5 py-3">
                  <div>
                    <Link to={`/orders/${order.id}`} className="text-sm font-medium text-accent">
                      {order.order_number}
                    </Link>
                    <p className="text-xs text-muted">{order.customer_name}</p>
                  </div>
                  <p className="text-sm tabular-nums">{formatMoney(order.total_amount)}</p>
                  <StatusBadge kind="order" value={order.status} />
                </li>
              ))
            )}
          </ul>
        </article>
        <article className="rounded-[12px] border border-line bg-surface">
          <div className="flex items-center justify-between px-5 py-4">
            <h2 className="text-base font-semibold">Low stock</h2>
            <Link to="/products" className="text-sm text-accent">View catalog</Link>
          </div>
          <ul>
            {data.low_stock_products.length === 0 ? (
              <li className="px-5 pb-5 text-sm text-muted">No products are at or below the threshold.</li>
            ) : (
              data.low_stock_products.map((product) => (
                <li key={product.id} className="flex items-center justify-between gap-3 border-t border-line px-5 py-3">
                  <div>
                    <p className="text-sm">{product.name}</p>
                    <p className="text-xs text-muted">{product.sku}</p>
                  </div>
                  <p className="text-sm tabular-nums">{product.stock_quantity}</p>
                  <StatusBadge kind="stock" value={product.stock_status} />
                </li>
              ))
            )}
          </ul>
        </article>
      </div>
    </section>
  );
}
