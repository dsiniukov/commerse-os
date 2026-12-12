import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { Button } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/States";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { useToast, type ToastTone } from "../../components/ui/useToast";
import { isApiError } from "../../lib/api/client";
import { errorMessage } from "../../lib/api/errors";
import { getOrder, queryKeys, retryOrder } from "../../lib/api/resources";
import type { DispatchStatus, Order } from "../../lib/api/types";
import { canRedispatch, eventDetail, eventLabel, formatTimestamp } from "../../lib/format";
import { formatCents, formatMoney, lineCents } from "../../lib/money";
import {
  observationExpired,
  pollInterval,
  POLL_STOP_MS,
  shouldResumeOnVisible,
  terminalOutcomeKey,
} from "./polling";

// Recovery copy for an order that can still be redispatched. A CONFIRMED or REJECTED
// order never shows it: its dispatch status is history, not a problem to fix.
const DISPATCH_COPY: Partial<Record<DispatchStatus, string>> = {
  failed: "Dispatch failed. The original order remains saved. Retry dispatch without creating a new order.",
  uncertain: "Dispatch is uncertain. The order was saved. Retry is safe and does not create a second order.",
  not_dispatched: "No broker dispatch is recorded for this order. Retry dispatch to queue it. This does not create a second order.",
};

/** Toast copy for the outcome of this redispatch request, not the persisted projection. */
function redispatchOutcome(dispatch: Order["dispatch"]): { message: string; tone: ToastTone } {
  switch (dispatch.status) {
    case "confirmed":
      return { message: "Redispatch queued. The broker accepted it; the order is still processing.", tone: "success" };
    case "failed":
      return { message: "Redispatch failed. The order is still saved. Try again when the broker is available.", tone: "error" };
    case "uncertain":
      return {
        message: "Queue confirmation not received. The order is saved, and retrying dispatch is safe.",
        tone: "warning",
      };
    case "not_dispatched":
      return {
        message: `Redispatch was not queued.${dispatch.detail ? ` ${dispatch.detail}` : ""} The order is still saved.`,
        tone: "error",
      };
  }
}

const RELATED_QUERY_KEYS = [["orders"], ["products"], ["product-search"], queryKeys.dashboard, ["activity"]] as const;

export function OrderDetailRoute() {
  const { id = "" } = useParams();
  return <OrderDetailPage key={id} />;
}

export function OrderDetailPage() {
  const { id = "" } = useParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const lastOutcome = useRef<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [retryError, setRetryError] = useState("");

  const order = useQuery({
    queryKey: queryKeys.order(id),
    queryFn: ({ signal }) => getOrder(id, signal),
    enabled: Boolean(id),
    refetchInterval: (query) =>
      pollInterval({
        elapsedMs: Date.now() - startedAt,
        status: query.state.data?.status,
        hidden: document.hidden,
        errored: query.state.status === "error",
      }),
  });

  function restartObservation() {
    const stamp = Date.now();
    setStartedAt(stamp);
    setNow(stamp);
  }

  /** A manual refresh or retry starts a new observation window, then fetches. */
  function refresh() {
    restartObservation();
    void order.refetch();
  }

  // A one-second clock drives the delayed-processing notice. It runs only while a
  // pending order is inside its observation window.
  const watching = order.data?.status === "PENDING" && !observationExpired(now - startedAt, order.data.status);
  useEffect(() => {
    if (!watching) {
      return;
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [watching]);

  // Time spent in a hidden tab must not leave a stale Pending on screen: when the tab
  // becomes visible again, refetch once and restart the bounded observation window.
  useEffect(() => {
    function onVisibilityChange() {
      if (document.hidden) {
        return;
      }
      const state = queryClient.getQueryState<Order>(queryKeys.order(id));
      if (!shouldResumeOnVisible(state?.data?.status, state?.status === "error")) {
        return;
      }
      const stamp = Date.now();
      setStartedAt(stamp);
      setNow(stamp);
      void queryClient.refetchQueries({ queryKey: queryKeys.order(id), exact: true });
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [id, queryClient]);

  const outcomeKey = terminalOutcomeKey(order.data?.status, order.data?.dispatch.attempt);
  useEffect(() => {
    if (outcomeKey === null || lastOutcome.current === outcomeKey) {
      return;
    }
    lastOutcome.current = outcomeKey;
    for (const queryKey of RELATED_QUERY_KEYS) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [outcomeKey, queryClient]);

  const redispatch = useMutation({
    mutationFn: () => retryOrder(id),
    onMutate: () => setRetryError(""),
    onSuccess: async (result) => {
      const outcome = redispatchOutcome(result.dispatch);
      toast(outcome.message, { tone: outcome.tone });
      if (result.dispatch.status === "confirmed" || result.dispatch.status === "uncertain") {
        restartObservation();
      }
      await order.refetch();
    },
    onError: async (cause) => {
      if (isApiError(cause) && cause.status === 409) {
        await order.refetch();
      }
      setRetryError(errorMessage(cause, "Redispatch failed."));
    },
  });

  if (order.isLoading) {
    return <LoadingState label="Loading order" />;
  }
  if (!order.data) {
    const missing = isApiError(order.error) && order.error.status === 404;
    return (
      <ErrorState
        message={missing ? "This order could not be loaded. It does not exist." : "This order could not be loaded."}
        onRetry={refresh}
      />
    );
  }
  const data = order.data;
  const elapsed = now - startedAt;
  const delayed = observationExpired(elapsed, data.status);
  const recoverable = canRedispatch(data.status);
  const dispatchCopy = recoverable ? DISPATCH_COPY[data.dispatch.status] : undefined;

  return (
    <section className="motion-enter space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-semibold" data-cy="page-title">{data.order_number}</h1>
          <p className="mt-2 text-sm text-muted">{data.customer_name} · {formatTimestamp(data.created_at)}</p>
        </div>
        <div className="flex gap-2">
          <Button data-cy="order-refresh" onClick={refresh}>Refresh</Button>
          <Link to="/orders" className="inline-flex min-h-11 items-center rounded-[8px] border border-line px-4 text-sm">All orders</Link>
        </div>
      </div>
      {order.isError ? (
        <p data-cy="order-refresh-error" role="alert" className="rounded-[12px] border border-danger/40 bg-danger/10 p-4 text-sm">
          The latest refresh failed, so automatic refresh has stopped. The details below may be out of date. Use Refresh to try again.
        </p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-3">
        <article className="rounded-[12px] border border-line bg-surface p-5">
          <p className="text-sm text-muted">Order status</p>
          <div className="mt-3" data-cy="order-status"><StatusBadge kind="order" value={data.status} /></div>
        </article>
        <article className="rounded-[12px] border border-line bg-surface p-5">
          <p className="text-sm text-muted">Authoritative total</p>
          <p data-cy="authoritative-total" className="mt-3 text-[28px] font-semibold tabular-nums">{formatMoney(data.total_amount)}</p>
        </article>
        <article className="rounded-[12px] border border-line bg-surface p-5">
          <p className="text-sm text-muted">Dispatch status</p>
          <div className="mt-3" data-cy="dispatch-status">
            <StatusBadge kind="dispatch" value={data.dispatch.status} neutral={!recoverable} />
          </div>
          <p data-cy="dispatch-attempt" className="mt-2 text-xs text-muted">
            {data.dispatch.attempt > 0 ? `Attempt ${data.dispatch.attempt}.` : "No dispatch attempt recorded."}
            {data.dispatch.status === "confirmed" ? " Broker accepted is not an order confirmation." : null}
          </p>
        </article>
      </div>
      {data.failure_reason ? (
        <p data-cy="order-rejection-reason" role="status" className="rounded-[12px] border border-danger/40 bg-danger/10 p-4 text-sm">
          {data.failure_reason}
        </p>
      ) : null}
      {dispatchCopy ? (
        <p data-cy="dispatch-recovery" className="rounded-[12px] border border-warning/40 bg-warning/10 p-4 text-sm">{dispatchCopy}</p>
      ) : null}
      {delayed ? (
        <div data-cy="order-delayed" className="rounded-[12px] border border-line bg-surface p-4 text-sm">
          <p>Processing is taking longer than a minute. Automatic refresh has stopped. Refresh to watch again, or redispatch if the order is still pending or failed.</p>
          <p className="mt-1 text-xs text-muted">Observed for {Math.round(POLL_STOP_MS / 1000)} seconds.</p>
        </div>
      ) : null}
      {retryError ? <p role="alert" className="text-sm text-danger">{retryError}</p> : null}
      {recoverable ? (
        <Button data-cy="order-redispatch" variant="primary" disabled={redispatch.isPending} onClick={() => redispatch.mutate()}>
          {redispatch.isPending ? "Retrying dispatch" : "Retry dispatch"}
        </Button>
      ) : null}
      <div className="grid gap-4 xl:grid-cols-[1.8fr_1fr]">
        <article className="rounded-[12px] border border-line bg-surface p-5">
          <h2 className="text-base font-semibold">Order items</h2>
          <p className="text-xs text-muted">Price snapshots</p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead className="text-[11px] tracking-wide text-muted uppercase">
                <tr>
                  <th className="py-2 font-medium">Product</th>
                  <th className="py-2 font-medium">Unit price</th>
                  <th className="py-2 font-medium">Qty</th>
                  <th className="py-2 font-medium">Subtotal</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <tr key={item.id} className="border-t border-line">
                    <td className="py-3">
                      <p>{item.name}</p>
                      <p className="text-xs text-muted">{item.sku}</p>
                    </td>
                    <td className="py-3 tabular-nums">{formatMoney(item.unit_price)}</td>
                    <td className="py-3 tabular-nums">{item.quantity}</td>
                    <td className="py-3 tabular-nums">{formatCents(lineCents(item.unit_price, item.quantity))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </article>
        <article className="rounded-[12px] border border-line bg-surface p-5">
          <h2 className="text-base font-semibold">Processing history</h2>
          <ol data-cy="order-timeline" className="mt-4 space-y-4">
            {data.events.map((event) => (
              <li key={event.id}>
                <p className="text-sm font-medium">{eventLabel(event.event_type)}</p>
                <p className="text-xs text-muted">{eventDetail(event.details) || "No extra detail"}</p>
                <p className="text-xs text-muted">{formatTimestamp(event.created_at)}</p>
              </li>
            ))}
          </ol>
        </article>
      </div>
    </section>
  );
}
