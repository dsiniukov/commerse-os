import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { Button } from "../../components/ui/Button";
import { controlClass, filterControlClass } from "../../components/ui/Field";
import { Pagination } from "../../components/ui/Pagination";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/States";
import { listActivity, queryKeys } from "../../lib/api/resources";
import { eventDetail, eventLabel, formatTimestamp } from "../../lib/format";

const EVENT_TYPES = [
  "order_created",
  "dispatch_confirmed",
  "dispatch_failed",
  "dispatch_uncertain",
  "order_confirmed",
  "order_rejected",
  "order_failed",
  "order_redispatched",
];

export function ActivityPage() {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get("page") ?? "1") || 1;
  const eventType = params.get("event_type") ?? "";
  const [orderId, setOrderId] = useState(params.get("order_id") ?? "");
  const queryClient = useQueryClient();
  const query = { page, eventType, orderId: params.get("order_id") ?? "" };
  const activity = useQuery({
    queryKey: queryKeys.activity(query),
    queryFn: ({ signal }) => listActivity(query, signal),
  });

  function update(next: { page?: number; eventType?: string; orderId?: string }) {
    const search = new URLSearchParams(params);
    const merged = { page, eventType, orderId: query.orderId, ...next };
    if (merged.eventType) search.set("event_type", merged.eventType);
    else search.delete("event_type");
    if (merged.orderId) search.set("order_id", merged.orderId);
    else search.delete("order_id");
    if (merged.page > 1) search.set("page", String(merged.page));
    else search.delete("page");
    setParams(search);
  }

  return (
    <section className="motion-enter space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-semibold" data-cy="page-title">Activity</h1>
          <p className="mt-2 text-sm text-muted">Review persisted order events. Nothing here is inferred.</p>
        </div>
        <Button onClick={() => void queryClient.invalidateQueries({ queryKey: ["activity"] })}>Refresh</Button>
      </div>
      <div className="rounded-[12px] border border-line bg-surface">
        <form
          className="flex flex-wrap gap-2 border-b border-line p-4"
          onSubmit={(event) => {
            event.preventDefault();
            update({ orderId: orderId.trim(), page: 1 });
          }}
        >
          <select
            className={filterControlClass}
            aria-label="Event type"
            value={eventType}
            onChange={(event) => update({ eventType: event.target.value, page: 1 })}
          >
            <option value="">All event types</option>
            {EVENT_TYPES.map((type) => (
              <option key={type} value={type}>{eventLabel(type)}</option>
            ))}
          </select>
          <input
            className={`${controlClass} min-w-56 flex-1`}
            aria-label="Order id"
            placeholder="Filter by order id"
            value={orderId}
            onChange={(event) => setOrderId(event.target.value)}
          />
          <Button type="submit">Apply</Button>
        </form>
        {activity.isLoading ? <div className="p-4"><LoadingState label="Loading activity" /></div> : null}
        {activity.isError ? <div className="p-4"><ErrorState message="Activity could not be loaded." onRetry={() => void activity.refetch()} /></div> : null}
        {activity.data && activity.data.items.length === 0 ? (
          <div className="p-4"><EmptyState title="No events" body="No persisted events match this filter." /></div>
        ) : null}
        {activity.data && activity.data.items.length > 0 ? (
          <div className="overflow-x-auto">
            <table data-cy="activity-table" className="w-full min-w-[720px] text-left text-sm">
              <thead className="text-[11px] tracking-wide text-muted uppercase">
                <tr>
                  <th className="px-4 py-3 font-medium">Time</th>
                  <th className="px-4 py-3 font-medium">Order</th>
                  <th className="px-4 py-3 font-medium">Event</th>
                  <th className="px-4 py-3 font-medium">Details</th>
                </tr>
              </thead>
              <tbody>
                {activity.data.items.map((item) => (
                  <tr key={item.id} className="border-t border-line">
                    <td className="px-4 py-3 text-muted">{formatTimestamp(item.created_at)}</td>
                    <td className="px-4 py-3">
                      <Link className="text-accent" to={`/orders/${item.order_id}`}>{item.order_number}</Link>
                    </td>
                    <td className="px-4 py-3">{eventLabel(item.event_type)}</td>
                    <td className="px-4 py-3 text-muted">{eventDetail(item.details) || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {activity.data ? (
          <Pagination
            page={activity.data.page}
            pageSize={activity.data.page_size}
            total={activity.data.total}
            onPage={(nextPage) => update({ page: nextPage })}
          />
        ) : null}
      </div>
    </section>
  );
}
