import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { Link, useNavigate } from "react-router-dom";
import { z } from "zod";

import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Dialog";
import { controlBaseClass, controlClass, Field } from "../../components/ui/Field";
import { useToast } from "../../components/ui/useToast";
import { isApiError } from "../../lib/api/client";
import { errorMessage } from "../../lib/api/errors";
import { createOrder, searchActiveProducts } from "../../lib/api/resources";
import type { Product } from "../../lib/api/types";
import {
  clearSubmission,
  createSubmission,
  payloadsEqual,
  readSubmission,
  writeSubmission,
  type OrderPayload,
  type SubmissionRecord,
} from "../../lib/idempotency";
import {
  formatCents,
  formatMoney,
  isWholeQuantity,
  lineCents,
  MAX_ORDER_TOTAL_CENTS,
  sumCents,
} from "../../lib/money";
import {
  formatCount,
  MAX_ORDER_LINE_QUANTITY,
  MAX_ORDER_LINES,
  pluralize,
  textField,
  wholeNumberField,
} from "../../lib/validation";

const formSchema = z
  .object({
    customer_name: textField("Customer name", 120),
    items: z
      .array(
        z.object({
          product_id: z.string().uuid(),
          quantity: wholeNumberField({
            missing: "Enter a quantity.",
            label: "Quantity",
            min: 1,
            max: MAX_ORDER_LINE_QUANTITY,
          }),
        }),
      )
      .min(1, "Add at least one product.")
      .max(MAX_ORDER_LINES, `An order can have at most ${MAX_ORDER_LINES} products.`),
  })
  .superRefine((value, context) => {
    const ids = value.items.map((item) => item.product_id);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({ code: "custom", message: "Each product can appear only once.", path: ["items"] });
    }
  });

type FormValues = z.infer<typeof formSchema>;

const TOTAL_LIMIT_ERROR_ID = "order-total-limit-error";

const inFlightKeys = new Set<string>();

type Submission = { key: string; payload: OrderPayload };

/**
 * A request can settle after its page has unmounted and the user has started another
 * order under a new key. Its outcome may then clear or rewrite the stored record only
 * while that record still belongs to the key the request was sent with.
 */
function storageBelongsTo(key: string): boolean {
  return readSubmission(sessionStorage)?.idempotencyKey === key;
}

function toPayload(values: FormValues): OrderPayload {
  return {
    customer_name: values.customer_name.trim(),
    items: values.items.map((item) => ({ product_id: item.product_id, quantity: item.quantity })),
  };
}

export function CreateOrderPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  // A stored key is reused only if something was sent with it. A key that was never
  // sent is replaced, so a duplicated browser tab (which copies sessionStorage) cannot
  // create a second, different order under the same key.
  const [record, setRecord] = useState<SubmissionRecord>(() => {
    const saved = readSubmission(sessionStorage);
    return saved?.submittedPayload ? saved : createSubmission();
  });
  // The record is marked ambiguous before every request so a reload mid-request can
  // recover safely. The banner is shown only for a genuinely unresolved outcome: one
  // restored from storage on mount, or a request that ended without a definite answer.
  const [unresolved, setUnresolved] = useState(() => record.ambiguous);
  const [catalog, setCatalog] = useState<Record<string, Product>>(() => {
    const saved = readSubmission(sessionStorage);
    const initial: Record<string, Product> = {};
    for (const line of saved?.lines ?? []) {
      initial[line.product_id] = {
        id: line.product_id,
        sku: line.sku,
        name: line.name,
        category: "",
        price: line.price,
        stock_quantity: line.stock_quantity,
        stock_status: "in_stock",
        is_active: true,
        created_at: "",
        updated_at: "",
      };
    }
    return initial;
  });
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const [abandonOpen, setAbandonOpen] = useState(false);
  const locked = record.ambiguous;

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      customer_name: record.submittedPayload?.customer_name ?? "",
      items: record.submittedPayload?.items ?? [],
    },
  });
  const lines = useFieldArray({ control: form.control, name: "items" });
  const watchedItems = useWatch({ control: form.control, name: "items" }) ?? [];
  const watched = { items: watchedItems };
  const products = useQuery({
    queryKey: ["product-search", search],
    queryFn: ({ signal }) => searchActiveProducts(search, signal),
  });

  useEffect(() => {
    writeSubmission(sessionStorage, record);
  }, [record]);

  const mutation = useMutation({
    mutationFn: ({ key, payload }: Submission) =>
      createOrder({
        idempotency_key: key,
        customer_name: payload.customer_name,
        items: payload.items,
      }),
    onSuccess: (order, { key }) => {
      if (!storageBelongsTo(key)) {
        // The user abandoned this submission and may be entering it again. Say that it
        // was saved after all, without leaving the page or touching the newer record.
        toast(`Order ${order.order_number} from the abandoned submission was saved after all. Check Orders before entering it again.`, {
          tone: "warning",
        });
        void queryClient.invalidateQueries({ queryKey: ["orders"] });
        return;
      }
      clearSubmission(sessionStorage);
      navigate(`/orders/${order.id}`);
    },
    onError: (cause, { key }) => {
      if (isApiError(cause) && cause.status === 409) {
        setConflict(true);
        setUnresolved(false);
        setRecord((current) => ({ ...current, ambiguous: false }));
        setMessage(`${cause.message} Start a new order before changing the payload.`);
        return;
      }
      if (isApiError(cause) && cause.status >= 400 && cause.status < 500) {
        // Any other 4xx is rejected before anything is stored under the key, so the key
        // may carry a corrected payload.
        const next = { ...record, ambiguous: false, submittedPayload: null };
        setUnresolved(false);
        setRecord(next);
        if (storageBelongsTo(key)) {
          writeSubmission(sessionStorage, next);
        }
        setMessage(errorMessage(cause, "The order was not accepted."));
        return;
      }
      setUnresolved(true);
      setRecord((current) => ({ ...current, ambiguous: true }));
      setMessage(
        `${errorMessage(cause, "The response was ambiguous.")} The original order may already exist. Retry uses the same idempotency key.`,
      );
    },
    onSettled: (_order, _cause, { key }) => {
      inFlightKeys.delete(key);
    },
  });

  function submitPayload(payload: OrderPayload) {
    if (inFlightKeys.has(record.idempotencyKey)) {
      return;
    }
    inFlightKeys.add(record.idempotencyKey);
    const next = {
      ...record,
      submittedPayload: payload,
      ambiguous: true,
      lines: payload.items.flatMap((item) => {
        const product = catalog[item.product_id];
        return product
          ? [{ product_id: product.id, name: product.name, sku: product.sku, price: product.price, stock_quantity: product.stock_quantity }]
          : [];
      }),
    };
    setRecord(next);
    writeSubmission(sessionStorage, next);
    setUnresolved(false);
    setMessage("");
    mutation.mutate({ key: record.idempotencyKey, payload });
  }

  // Preview only. Quantities that are not whole numbers leave the total unknown
  // instead of crashing; the server computes and stores the authoritative total.
  const priced = watched.items.every((item) => catalog[item.product_id]);
  const cents = priced
    ? sumCents(watched.items.map((item) => lineCents(catalog[item.product_id].price, item.quantity)))
    : null;
  const totalTooLarge = cents !== null && cents > MAX_ORDER_TOTAL_CENTS;
  const units = watched.items.every((item) => isWholeQuantity(item.quantity))
    ? watched.items.reduce((total, item) => total + BigInt(item.quantity), 0n)
    : null;
  const itemsError = form.formState.errors.items?.message ?? form.formState.errors.items?.root?.message;
  const atLineLimit = lines.fields.length >= MAX_ORDER_LINES;
  const showUnresolved = locked && unresolved && !mutation.isPending;

  return (
    <section className="motion-enter space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-semibold" data-cy="page-title">Create order</h1>
          <p className="mt-2 text-sm text-muted">Build a multi-product order. Inventory is validated during asynchronous processing.</p>
        </div>
        <Link to="/orders" className="inline-flex min-h-11 items-center rounded-[8px] border border-line px-4 text-sm">Cancel</Link>
      </div>
      {showUnresolved ? (
        <div data-cy="order-submission-ambiguous" role="alert" className="rounded-[12px] border border-warning/50 bg-warning/10 p-4 text-sm">
          <p>The previous submission did not return a definite response. Retry the original payload, or abandon it and start a new order.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              data-cy="order-submission-retry"
              variant="primary"
              disabled={mutation.isPending || !record.submittedPayload}
              onClick={() => record.submittedPayload && submitPayload(record.submittedPayload)}
            >
              Retry submission
            </Button>
            <Button disabled={mutation.isPending} onClick={() => setAbandonOpen(true)}>
              Start a new order
            </Button>
          </div>
        </div>
      ) : null}
      {conflict && !locked ? (
        <div role="status" className="rounded-[12px] border border-warning/50 bg-warning/10 p-4 text-sm">
          <p>{message}</p>
          <Button className="mt-3" disabled={mutation.isPending} onClick={() => setAbandonOpen(true)}>
            Start a new order
          </Button>
        </div>
      ) : null}
      <form
        className="grid gap-4 xl:grid-cols-[1.8fr_1fr]"
        noValidate
        onSubmit={form.handleSubmit((values) => {
          if (totalTooLarge) {
            return;
          }
          const payload = toPayload(values);
          // Once a payload has been sent with this key, the key belongs to that payload.
          // A different payload needs a new key, which only abandonment creates. The
          // same payload is resent exactly as it was stored.
          if (record.submittedPayload) {
            if (!payloadsEqual(record.submittedPayload, payload)) {
              setAbandonOpen(true);
              return;
            }
            submitPayload(record.submittedPayload);
            return;
          }
          submitPayload(payload);
        })}
      >
        <div className="space-y-4">
          <section className="rounded-[12px] border border-line bg-surface p-5">
            <h2 className="text-base font-semibold">Customer information</h2>
            <div className="mt-4">
              <Field label="Customer name" error={form.formState.errors.customer_name?.message}>
                <input
                  data-cy="order-customer"
                  className={controlClass}
                  disabled={locked}
                  {...form.register("customer_name")}
                />
              </Field>
            </div>
          </section>
          <section className="rounded-[12px] border border-line bg-surface p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Order items</h2>
              <p className="text-xs text-muted">{pluralize(watched.items.length, "product")}</p>
            </div>
            <ul className="mt-4 divide-y divide-line">
              {lines.fields.map((field, index) => {
                const product = catalog[field.product_id];
                const quantity = watched.items[index]?.quantity ?? Number.NaN;
                const overStock = product ? quantity > product.stock_quantity : false;
                const quantityError = form.formState.errors.items?.[index]?.quantity?.message;
                const quantityErrorId = `order-line-${field.id}-quantity-error`;
                return (
                  <li key={field.id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-40 flex-1">
                      <p className="text-sm font-medium">{product?.name ?? field.product_id}</p>
                      <p className="text-xs text-muted">
                        {product ? `${formatMoney(product.price)} · ${formatCount(product.stock_quantity)} available` : "Saved product"}
                      </p>
                      {overStock ? (
                        <p className="text-xs text-warning">Quantity is above the displayed stock. The server may reject the order.</p>
                      ) : null}
                    </div>
                    <input
                      data-cy="order-quantity"
                      className={`${controlBaseClass} w-28`}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={MAX_ORDER_LINE_QUANTITY}
                      step={1}
                      disabled={locked}
                      aria-label={`Quantity for ${product?.name ?? "product"}`}
                      aria-invalid={quantityError ? true : undefined}
                      aria-describedby={quantityError ? quantityErrorId : undefined}
                      {...form.register(`items.${index}.quantity`, { valueAsNumber: true })}
                    />
                    <p className="min-w-24 text-right text-sm tabular-nums">
                      {product ? formatCents(lineCents(product.price, quantity)) : "—"}
                    </p>
                    <Button disabled={locked} aria-label={`Remove ${product?.name ?? "product"}`} onClick={() => lines.remove(index)}>Remove</Button>
                    {quantityError ? (
                      <p id={quantityErrorId} data-cy="order-quantity-error" className="w-full text-xs text-danger">
                        {quantityError}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {itemsError ? (
              <p role="alert" data-cy="order-items-error" className="mt-2 text-sm text-danger">{itemsError}</p>
            ) : null}
            <div className="mt-4">
              <Field label="Add a product">
                <input
                  data-cy="order-product-picker"
                  className={controlClass}
                  disabled={locked || atLineLimit}
                  placeholder={atLineLimit ? `Limit of ${MAX_ORDER_LINES} products reached` : "Search active products"}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                    }
                  }}
                />
              </Field>
              {products.isError ? (
                <p role="alert" className="mt-2 text-sm text-danger">
                  Products could not be loaded.{" "}
                  <button type="button" className="underline" onClick={() => void products.refetch()}>
                    Try again
                  </button>
                </p>
              ) : null}
              <ul className="mt-2">
                {(products.data?.items ?? []).map((product) => {
                  const selected = watched.items.some((item) => item.product_id === product.id);
                  return (
                    <li key={product.id}>
                      <button
                        type="button"
                        className="flex min-h-11 w-full items-center justify-between rounded-[8px] px-2 text-left text-sm hover:bg-raised disabled:opacity-50"
                        disabled={locked || selected || atLineLimit}
                        onClick={() => {
                          setCatalog((current) => ({ ...current, [product.id]: product }));
                          lines.append({ product_id: product.id, quantity: 1 });
                          setSearch("");
                        }}
                      >
                        <span>{product.name}</span>
                        <span className="text-muted">{product.sku} · {formatCount(product.stock_quantity)} available</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>
        </div>
        <aside className="h-fit rounded-[12px] border border-line bg-surface p-5">
          <h2 className="text-base font-semibold">Order summary</h2>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between"><dt>Line items</dt><dd>{watched.items.length}</dd></div>
            <div className="flex justify-between">
              <dt>Total units</dt>
              <dd>{units === null ? "—" : units.toLocaleString("en-US")}</dd>
            </div>
          </dl>
          <div className="mt-4 flex items-end justify-between border-t border-line pt-4">
            <p className="text-sm text-muted">Estimated total</p>
            <p data-cy="estimated-total" className="text-[28px] leading-none font-semibold tabular-nums">
              {formatCents(cents)}
            </p>
          </div>
          {totalTooLarge ? (
            <p id={TOTAL_LIMIT_ERROR_ID} role="alert" data-cy="order-total-limit" className="mt-3 text-sm text-danger">
              The estimated total is above the {formatCents(MAX_ORDER_TOTAL_CENTS)} order limit. Lower the quantities or split the order.
            </p>
          ) : null}
          <p className="mt-3 text-xs text-muted">Prices and stock shown are estimates. The server persists the authoritative total and processes inventory asynchronously.</p>
          {message && !conflict ? <p role="alert" className="mt-3 text-sm text-danger">{message}</p> : null}
          <Button
            data-cy="order-submit"
            className="mt-4 w-full"
            variant="primary"
            type="submit"
            disabled={locked || mutation.isPending || totalTooLarge}
            aria-describedby={totalTooLarge ? TOTAL_LIMIT_ERROR_ID : undefined}
          >
            {mutation.isPending ? "Submitting" : "Submit order"}
          </Button>
        </aside>
      </form>
      <Dialog open={abandonOpen} title="Start a new order?" onClose={() => setAbandonOpen(false)}>
        <p className="text-sm text-muted">
          Changing this submission creates a new idempotency key. If the first request already created an order, the new key can create a second order.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setAbandonOpen(false)}>Keep original</Button>
          <Button
            variant="danger"
            onClick={() => {
              const fresh = createSubmission();
              clearSubmission(sessionStorage);
              writeSubmission(sessionStorage, fresh);
              setRecord(fresh);
              setUnresolved(false);
              setConflict(false);
              form.reset({ customer_name: "", items: [] });
              setMessage("");
              setAbandonOpen(false);
            }}
          >
            Start new order
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
