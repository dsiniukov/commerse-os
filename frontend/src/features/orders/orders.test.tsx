import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";

import { createQueryClient } from "../../app/queryClient";
import { routes } from "../../app/router";
import { ToastProvider } from "../../components/ui/Toast";
import type { Order } from "../../lib/api/types";
import { SUBMISSION_STORAGE_KEY, type SubmissionRecord } from "../../lib/idempotency";

const productId = "11111111-1111-4111-8111-111111111111";
const orderId = "22222222-2222-4222-8222-222222222222";
const orderPath = `/orders/${orderId}`;

const product = {
  id: productId,
  sku: "LAMP",
  name: "Lamp",
  category: "Lighting",
  price: "10.10",
  stock_quantity: 5,
  stock_status: "in_stock",
  is_active: true,
  created_at: "2026-12-04T10:00:00Z",
  updated_at: "2026-12-04T10:00:00Z",
};

function orderFixture(overrides: Partial<Order> = {}): Order {
  return {
    id: orderId,
    order_number: "ORD-000123",
    customer_name: "Northwind",
    status: "PENDING",
    total_amount: "20.20",
    failure_reason: null,
    created_at: "2026-12-04T10:00:00Z",
    updated_at: "2026-12-04T10:00:00Z",
    idempotency_key: "33333333-3333-4333-8333-333333333333",
    dispatch: { status: "confirmed", attempt: 1, detail: null },
    items: [
      {
        id: "44444444-4444-4444-8444-444444444444",
        product_id: productId,
        sku: "LAMP",
        name: "Lamp",
        quantity: 2,
        unit_price: "10.10",
      },
    ],
    events: [
      {
        id: "55555555-5555-4555-8555-555555555555",
        event_type: "order_created",
        details: { total_amount: "20.20" },
        created_at: "2026-12-04T10:00:00Z",
      },
    ],
    ...overrides,
  };
}

function renderAt(path: string, client: QueryClient = createQueryClient()) {
  const memoryRouter = createMemoryRouter(routes, { initialEntries: [path] });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={memoryRouter} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type CreateBody = { idempotency_key: string; customer_name: string; items: Array<{ product_id: string; quantity: number }> };

function storedRecord(): SubmissionRecord {
  return JSON.parse(sessionStorage.getItem(SUBMISSION_STORAGE_KEY) ?? "{}") as SubmissionRecord;
}

/** The product picker option, not the "Remove Lamp" button of an added line. */
function pickerOption() {
  return screen.findByRole("button", { name: /LAMP · 5 available/ });
}

function ambiguousBanner() {
  return document.querySelector("[data-cy=order-submission-ambiguous]");
}

async function addLampLine(customer = "Northwind") {
  fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: customer } });
  fireEvent.change(screen.getByLabelText("Add a product"), { target: { value: "Lamp" } });
  fireEvent.click(await pickerOption());
}

function productsOnly(price = "10.10") {
  const calls: CreateBody[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/products")) {
      return json({ items: [{ ...product, price }], page: 1, page_size: 8, total: 1 });
    }
    calls.push(JSON.parse(String(init?.body)) as CreateBody);
    return json(orderFixture(), 202);
  });
  vi.stubGlobal("fetch", mock);
  return calls;
}

describe("order submission", () => {
  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("shows a decimal-safe estimate and does not add the same product twice", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ items: [product], page: 1, page_size: 8, total: 1 })),
    );
    renderAt("/orders/new");
    fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: "Northwind" } });
    fireEvent.change(screen.getByLabelText("Add a product"), { target: { value: "Lamp" } });
    fireEvent.click(await pickerOption());
    expect(await pickerOption()).toBeDisabled();
    expect(screen.getByText("1 product")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Quantity for Lamp"), { target: { value: "2" } });
    expect(document.querySelector("[data-cy=estimated-total]")).toHaveTextContent("$20.20");
  });

  it("reuses the stored key after a network failure and does not replace it on 409", async () => {
    const calls: CreateBody[] = [];
    let failFirst: (cause: Error) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/products")) {
          return json({ items: [product], page: 1, page_size: 8, total: 1 });
        }
        calls.push(JSON.parse(String(init?.body)) as CreateBody);
        if (calls.length === 1) {
          return new Promise<Response>((_resolve, reject) => {
            failFirst = reject;
          });
        }
        return json(
          {
            code: "idempotency_conflict",
            message: "This idempotency key was already used with a different order payload.",
            details: [],
          },
          409,
        );
      }),
    );
    renderAt("/orders/new");
    await addLampLine();
    const key = storedRecord().idempotencyKey;
    fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
    fireEvent.click(screen.getByRole("button", { name: /Submit/ }));
    await waitFor(() => expect(calls).toHaveLength(1));

    // In flight: the record is already marked ambiguous for reload safety, but this page
    // instance must not claim the outcome is unknown before the request has finished.
    expect(storedRecord()).toMatchObject({
      idempotencyKey: key,
      ambiguous: true,
      submittedPayload: { customer_name: "Northwind", items: [{ product_id: productId, quantity: 1 }] },
    });
    expect(screen.getByRole("button", { name: "Submitting" })).toBeDisabled();
    expect(ambiguousBanner()).toBeNull();
    expect(screen.queryByText(/did not return a definite response/)).not.toBeInTheDocument();

    await act(async () => {
      failFirst(new TypeError("network down"));
    });
    expect(await screen.findByText(/did not return a definite response/)).toBeInTheDocument();
    expect(await screen.findByText(/same idempotency key/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry submission" }));
    expect(await screen.findByText(/already used/)).toBeInTheDocument();
    expect(calls).toHaveLength(2);
    expect(calls[0]?.idempotency_key).toBe(key);
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[0]).toEqual({
      idempotency_key: key,
      customer_name: "Northwind",
      items: [{ product_id: productId, quantity: 1 }],
    });
    // A 409 is a definite answer: the key and the original payload stay, ambiguity clears.
    expect(storedRecord()).toMatchObject({
      idempotencyKey: key,
      ambiguous: false,
      submittedPayload: { customer_name: "Northwind", items: [{ product_id: productId, quantity: 1 }] },
    });
    expect(ambiguousBanner()).toBeNull();
  });

  it("creates a new idempotency key only after abandonment is confirmed", async () => {
    const calls: CreateBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/products")) {
          return json({ items: [product], page: 1, page_size: 8, total: 1 });
        }
        if (init?.method === "POST") {
          calls.push(JSON.parse(String(init.body)) as CreateBody);
          if (calls.length === 1) {
            throw new TypeError("network down");
          }
          return json(orderFixture({ customer_name: "Contoso" }), 202);
        }
        return json(orderFixture({ customer_name: "Contoso" }));
      }),
    );
    renderAt("/orders/new");
    await addLampLine();
    const original = storedRecord().idempotencyKey;
    fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
    await screen.findByText(/did not return a definite response/);

    fireEvent.click(screen.getByRole("button", { name: "Start a new order" }));
    expect(await screen.findByRole("dialog", { name: "Start a new order?" })).toBeInTheDocument();
    expect(storedRecord().idempotencyKey).toBe(original);

    fireEvent.click(screen.getByRole("button", { name: "Keep original" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(storedRecord()).toMatchObject({ idempotencyKey: original, ambiguous: true });
    expect(ambiguousBanner()).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Start a new order" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start new order" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const fresh = storedRecord();
    expect(fresh.idempotencyKey).not.toBe(original);
    expect(fresh).toMatchObject({ ambiguous: false, submittedPayload: null });
    expect(ambiguousBanner()).toBeNull();
    expect(screen.getByLabelText("Customer name")).toHaveValue("");

    await addLampLine("Contoso");
    fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
    expect(await screen.findByRole("heading", { name: "ORD-000123" })).toBeInTheDocument();
    expect(calls).toHaveLength(2);
    expect(calls[0]?.idempotency_key).toBe(original);
    expect(calls[1]?.idempotency_key).toBe(fresh.idempotencyKey);
  });

  it("never sends a changed payload under a key that met a conflict", async () => {
    const calls: CreateBody[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/products")) {
          return json({ items: [product], page: 1, page_size: 8, total: 1 });
        }
        calls.push(JSON.parse(String(init?.body)) as CreateBody);
        return json({ code: "idempotency_conflict", message: "This idempotency key was already used.", details: [] }, 409);
      }),
    );
    renderAt("/orders/new");
    await addLampLine();
    fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
    expect(await screen.findByText(/already used/)).toBeInTheDocument();
    expect(calls).toHaveLength(1);

    // Only letter case and surrounding spaces differ, which the server treats as the
    // same payload: the stored payload is resent unchanged under the same key.
    fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: "  NORTHWIND " } });
    fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toEqual(calls[0]);

    // A different customer is a different order: it needs a new key, so nothing is sent.
    fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: "Contoso" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
    expect(await screen.findByRole("dialog", { name: "Start a new order?" })).toBeInTheDocument();
    expect(calls).toHaveLength(2);
  });

  it("replaces a stored key that was never sent and keeps one that was", async () => {
    productsOnly();
    sessionStorage.setItem(
      SUBMISSION_STORAGE_KEY,
      JSON.stringify({ idempotencyKey: "never-sent", submittedPayload: null, ambiguous: false }),
    );
    const first = renderAt("/orders/new");
    await waitFor(() => expect(storedRecord().idempotencyKey).not.toBe("never-sent"));
    first.unmount();

    const sent: SubmissionRecord = {
      idempotencyKey: "already-sent",
      submittedPayload: { customer_name: "Northwind", items: [{ product_id: productId, quantity: 1 }] },
      ambiguous: false,
    };
    sessionStorage.setItem(SUBMISSION_STORAGE_KEY, JSON.stringify(sent));
    renderAt("/orders/new");
    await waitFor(() => expect(screen.getByLabelText("Customer name")).toHaveValue("Northwind"));
    expect(storedRecord().idempotencyKey).toBe("already-sent");
  });

  it.each([
    ["is accepted", () => json(orderFixture(), 202), true],
    ["is rejected", () => json({ code: "validation_error", message: "Request validation failed.", details: [] }, 422), false],
  ])(
    "keeps a newer order's key when an abandoned request settles late and %s",
    async (_outcome, lateAnswer, saved) => {
      const calls: CreateBody[] = [];
      const pending: Array<{ resolve: (response: Response) => void; reject: (cause: Error) => void }> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === "POST") {
            calls.push(JSON.parse(String(init.body)) as CreateBody);
            return new Promise<Response>((resolve, reject) => {
              pending.push({ resolve, reject });
            });
          }
          if (String(input).includes("/products")) {
            return json({ items: [product], page: 1, page_size: 8, total: 1 });
          }
          return json(orderFixture());
        }),
      );
      const memoryRouter = createMemoryRouter(routes, { initialEntries: ["/orders/new"] });
      render(
        <QueryClientProvider client={createQueryClient()}>
          <ToastProvider>
            <RouterProvider router={memoryRouter} />
          </ToastProvider>
        </QueryClientProvider>,
      );

      // Order A is sent, and the user leaves the page and comes back while it is in flight.
      await addLampLine("Northwind");
      const first = storedRecord().idempotencyKey;
      fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
      await waitFor(() => expect(calls).toHaveLength(1));
      await act(async () => {
        await memoryRouter.navigate("/products");
      });
      await act(async () => {
        await memoryRouter.navigate("/orders/new");
      });

      // The user abandons A and sends order B under a new key.
      fireEvent.click(await screen.findByRole("button", { name: "Start a new order" }));
      fireEvent.click(await screen.findByRole("button", { name: "Start new order" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      await addLampLine("Contoso");
      fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
      await waitFor(() => expect(calls).toHaveLength(2));
      const second = calls[1]?.idempotency_key;
      expect(second).not.toBe(first);
      expect(storedRecord()).toMatchObject({ idempotencyKey: second, ambiguous: true });

      // A settles only now. Its outcome must not clear or rewrite B's record, or a lost
      // answer for B would leave nothing to retry and re-entering B would create it twice.
      await act(async () => {
        pending[0]?.resolve(lateAnswer());
      });
      expect(memoryRouter.state.location.pathname).toBe("/orders/new");
      // A late success is still a definite answer, so the user is told that A exists.
      const notice = /ORD-000123 from the abandoned submission was saved after all/;
      if (saved) {
        expect(await screen.findByText(notice)).toBeInTheDocument();
      } else {
        expect(screen.queryByText(notice)).not.toBeInTheDocument();
      }
      expect(storedRecord()).toMatchObject({
        idempotencyKey: second,
        ambiguous: true,
        submittedPayload: { customer_name: "Contoso", items: [{ product_id: productId, quantity: 1 }] },
      });

      await act(async () => {
        pending[1]?.reject(new TypeError("network down"));
      });
      expect(await screen.findByText(/did not return a definite response/)).toBeInTheDocument();
      expect(storedRecord()).toMatchObject({ idempotencyKey: second, ambiguous: true });
    },
  );
});

describe("order form validation", () => {
  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("explains an empty quantity on the line instead of doing nothing", async () => {
    const calls = productsOnly();
    renderAt("/orders/new");
    await addLampLine();
    const quantity = screen.getByLabelText("Quantity for Lamp");
    fireEvent.change(quantity, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
    const message = await screen.findByText("Enter a quantity.");
    expect(quantity).toHaveAttribute("aria-invalid", "true");
    expect(quantity).toHaveAttribute("aria-describedby", message.id);
    expect(document.querySelector("[data-cy=estimated-total]")).toHaveTextContent("—");
    expect(calls).toHaveLength(0);
  });

  it("rejects an enormous quantity without crashing the page", async () => {
    const calls = productsOnly();
    renderAt("/orders/new");
    await addLampLine();
    fireEvent.change(screen.getByLabelText("Quantity for Lamp"), { target: { value: "1e22" } });
    expect(screen.getByRole("heading", { name: "Create order" })).toBeInTheDocument();
    expect(document.querySelector("[data-cy=estimated-total]")).toHaveTextContent("—");
    fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
    expect(await screen.findByText("Quantity cannot exceed 1,000,000.")).toBeInTheDocument();
    expect(screen.queryByText(/Unexpected Application Error/)).not.toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it("shows why an order with every line removed cannot be submitted", async () => {
    const calls = productsOnly();
    renderAt("/orders/new");
    await addLampLine();
    fireEvent.click(screen.getByRole("button", { name: "Remove Lamp" }));
    expect(screen.getByText("0 products")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Submit order" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Add at least one product.");
    expect(calls).toHaveLength(0);
  });

  it("blocks submission when the estimated total is above the order limit", async () => {
    const calls = productsOnly("9999999999.99");
    renderAt("/orders/new");
    await addLampLine();
    fireEvent.change(screen.getByLabelText("Quantity for Lamp"), { target: { value: "1000" } });
    expect(document.querySelector("[data-cy=estimated-total]")).toHaveTextContent("$9,999,999,999,990.00");
    expect(await screen.findByRole("alert")).toHaveTextContent("above the $999,999,999,999.99 order limit");
    const submit = screen.getByRole("button", { name: "Submit order" });
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest("form") as HTMLFormElement);
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls).toHaveLength(0);
  });
});

function detailFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init));
  vi.stubGlobal("fetch", mock);
  return mock;
}

function orderGets(mock: ReturnType<typeof detailFetch>) {
  return mock.mock.calls.filter(([input, init]) => String(input).endsWith(orderPath) && !init?.method).length;
}

describe("order detail", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("separates broker acceptance from order confirmation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(orderFixture({ status: "CONFIRMED" }))));
    renderAt(orderPath);
    expect(await screen.findByText("Confirmed")).toBeInTheDocument();
    expect(screen.getByText("Broker accepted")).toBeInTheDocument();
    expect(document.querySelector("[data-cy=authoritative-total]")).toHaveTextContent("$20.20");
    expect(screen.queryByRole("button", { name: "Retry dispatch" })).not.toBeInTheDocument();
    expect(document.querySelector("[data-cy=dispatch-recovery]")).toBeNull();
  });

  it("shows a seeded confirmed order without a dispatch as normal history", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(
          orderFixture({
            order_number: "ORD-000010",
            status: "CONFIRMED",
            dispatch: { status: "not_dispatched", attempt: 0, detail: null },
          }),
        ),
      ),
    );
    renderAt(orderPath);
    const badge = await screen.findByText("Not dispatched");
    expect(badge).toHaveClass("bg-raised", "text-muted");
    expect(badge).not.toHaveClass("text-warning");
    expect(screen.getByText("No dispatch attempt recorded.")).toBeInTheDocument();
    expect(screen.queryByText(/Broker accepted is not an order confirmation/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Retry dispatch/)).not.toBeInTheDocument();
    expect(document.querySelector("[data-cy=dispatch-recovery]")).toBeNull();
  });

  it("shows a rejection reason and does not offer redispatch or recovery copy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(
          orderFixture({
            status: "REJECTED",
            failure_reason: "LAMP does not have enough stock",
            dispatch: { status: "failed", attempt: 1, detail: null },
          }),
        ),
      ),
    );
    renderAt(orderPath);
    expect(await screen.findByText("LAMP does not have enough stock")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry dispatch" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Retry dispatch without creating a new order/)).not.toBeInTheDocument();
    expect(screen.getByText("Dispatch failed")).toHaveClass("bg-raised");
  });

  it("offers redispatch and recovery copy while the order is pending", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(orderFixture({ dispatch: { status: "failed", attempt: 1, detail: null } }))),
    );
    renderAt(orderPath);
    expect(await screen.findByRole("button", { name: "Retry dispatch" })).toBeInTheDocument();
    expect(screen.getByText("Dispatch failed")).toHaveClass("text-danger");
    expect(document.querySelector("[data-cy=dispatch-recovery]")).toHaveTextContent("The original order remains saved");
  });

  it("words the redispatch toast from this request's dispatch outcome", async () => {
    const outcomes: Array<Order["dispatch"]> = [
      { status: "failed", attempt: 2, detail: null },
      { status: "not_dispatched", attempt: 2, detail: "The order changed before it could be queued." },
      { status: "confirmed", attempt: 3, detail: null },
    ];
    detailFetch((url, init) => {
      if (init?.method === "POST" && url.endsWith(`${orderPath}/retry`)) {
        const dispatch = outcomes.shift() ?? { status: "confirmed", attempt: 9, detail: null };
        return json(orderFixture({ dispatch }));
      }
      // The persisted projection the GET returns stays pending with a failed dispatch.
      return json(orderFixture({ dispatch: { status: "failed", attempt: 1, detail: null } }));
    });
    renderAt(orderPath);
    const retry = await screen.findByRole("button", { name: "Retry dispatch" });

    fireEvent.click(retry);
    const failed = await screen.findByText(/Redispatch failed\. The order is still saved/);
    expect(failed).toHaveAttribute("data-tone", "error");

    fireEvent.click(await screen.findByRole("button", { name: "Retry dispatch" }));
    const notQueued = await screen.findByText(/Redispatch was not queued\. The order changed before it could be queued\./);
    expect(notQueued).toHaveAttribute("data-tone", "error");

    fireEvent.click(await screen.findByRole("button", { name: "Retry dispatch" }));
    const queued = await screen.findByText(/Redispatch queued/);
    expect(queued).toHaveAttribute("data-tone", "success");
    expect(screen.queryByText("Redispatch requested")).not.toBeInTheDocument();
  });
});

describe("order detail polling", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it("stops polling an unknown order after the 404", async () => {
    const mock = detailFetch(() => json({ code: "not_found", message: "Order not found.", details: [] }, 404));
    renderAt(orderPath);
    expect(await screen.findByText(/This order could not be loaded/)).toBeInTheDocument();
    await advance(5000);
    expect(orderGets(mock)).toBe(1);

    // Returning to the tab does not resume polling a missing order either.
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await advance(3000);
    expect(orderGets(mock)).toBe(1);
  });

  it("polls a pending order and stops once it reaches a terminal status", async () => {
    let status: Order["status"] = "PENDING";
    const mock = detailFetch(() => json(orderFixture({ status })));
    renderAt(orderPath);
    expect(await screen.findByText("Pending")).toBeInTheDocument();
    await advance(1100);
    expect(orderGets(mock)).toBeGreaterThanOrEqual(2);
    status = "CONFIRMED";
    await advance(1100);
    expect(await screen.findByText("Confirmed")).toBeInTheDocument();
    const settled = orderGets(mock);
    await advance(10_000);
    expect(orderGets(mock)).toBe(settled);
  });

  it("refetches once and restarts observation when a hidden tab becomes visible", async () => {
    const mock = detailFetch(() => json(orderFixture({ status: "PENDING" })));
    renderAt(orderPath);
    expect(await screen.findByText("Pending")).toBeInTheDocument();
    await advance(61_000);
    expect(await screen.findByText(/Automatic refresh has stopped/)).toBeInTheDocument();
    const beforeVisible = orderGets(mock);
    await advance(10_000);
    expect(orderGets(mock)).toBe(beforeVisible);

    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await advance(50);
    expect(orderGets(mock)).toBe(beforeVisible + 1);
    expect(screen.queryByText(/Automatic refresh has stopped/)).not.toBeInTheDocument();
    await advance(1100);
    expect(orderGets(mock)).toBeGreaterThanOrEqual(beforeVisible + 2);
  });

  it("pauses polling while the tab is hidden and resumes when it is visible again", async () => {
    let hidden = false;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
    try {
      const mock = detailFetch(() => json(orderFixture({ status: "PENDING" })));
      renderAt(orderPath);
      expect(await screen.findByText("Pending")).toBeInTheDocument();
      await advance(1100);
      expect(orderGets(mock)).toBeGreaterThanOrEqual(2);

      hidden = true;
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      // A request already scheduled before the tab was hidden may still complete.
      await advance(1100);
      const whileHidden = orderGets(mock);
      await advance(20_000);
      expect(orderGets(mock)).toBe(whileHidden);

      hidden = false;
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await advance(50);
      expect(orderGets(mock)).toBeGreaterThanOrEqual(whileHidden + 1);
      await advance(1100);
      expect(orderGets(mock)).toBeGreaterThanOrEqual(whileHidden + 2);
    } finally {
      // Remove the own properties so the prototype getters apply again.
      Reflect.deleteProperty(document, "hidden");
      Reflect.deleteProperty(document, "visibilityState");
    }
  });

  it("invalidates related lists again when a redispatch reaches a new terminal outcome", async () => {
    let current = orderFixture({ status: "FAILED", dispatch: { status: "confirmed", attempt: 1, detail: null } });
    detailFetch((url, init) => {
      if (init?.method === "POST" && url.endsWith(`${orderPath}/retry`)) {
        current = orderFixture({ status: "PENDING", dispatch: { status: "confirmed", attempt: 2, detail: null } });
        return json(current);
      }
      if (url.endsWith(orderPath)) {
        return json(current);
      }
      return json({ items: [], page: 1, page_size: 20, total: 0 });
    });
    const client = createQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const ordersInvalidations = () =>
      invalidate.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(["orders"])).length;

    renderAt(orderPath, client);
    expect(await screen.findByText("Failed")).toBeInTheDocument();
    await waitFor(() => expect(ordersInvalidations()).toBe(1));

    fireEvent.click(screen.getByRole("button", { name: "Retry dispatch" }));
    expect(await screen.findByText("Pending")).toBeInTheDocument();
    expect(ordersInvalidations()).toBe(1);

    current = orderFixture({ status: "CONFIRMED", dispatch: { status: "confirmed", attempt: 2, detail: null } });
    await advance(1100);
    expect(await screen.findByText("Confirmed")).toBeInTheDocument();
    await waitFor(() => expect(ordersInvalidations()).toBe(2));
  });
});
