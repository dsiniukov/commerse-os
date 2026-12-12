import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";

import { createQueryClient } from "./app/queryClient";
import { routes } from "./app/router";
import { ToastProvider } from "./components/ui/Toast";

const summary = {
  confirmed_order_value_30d: "0.00",
  total_orders_30d: 0,
  active_product_count: 0,
  low_stock_product_count: 0,
  daily_confirmed: [],
  status_distribution: { PENDING: 0, CONFIRMED: 0, REJECTED: 0, FAILED: 0 },
  recent_orders: [],
  low_stock_products: [],
};

function renderAt(path: string) {
  const memoryRouter = createMemoryRouter(routes, { initialEntries: [path] });
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ToastProvider>
        <RouterProvider router={memoryRouter} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(summary), { status: 200, headers: { "Content-Type": "application/json" } })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("application shell", () => {
  it("shows the product name and overview", async () => {
    renderAt("/");
    expect(screen.getByText("commerse-os")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
  });

  it("keeps a direct order route on reload", async () => {
    renderAt("/orders/new");
    expect(await screen.findByRole("heading", { name: "Create order" })).toBeInTheDocument();
  });
});
