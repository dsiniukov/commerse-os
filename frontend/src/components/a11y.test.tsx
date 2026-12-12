import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";

import { createQueryClient } from "../app/queryClient";
import { routes } from "../app/router";
import { Dialog } from "./ui/Dialog";
import { ToastProvider } from "./ui/Toast";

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

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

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

async function openDrawer() {
  await screen.findByRole("heading", { name: "Overview" });
  const trigger = screen.getByRole("button", { name: "Open menu" });
  // Keyboard activation: the trigger has focus when Enter activates it.
  trigger.focus();
  fireEvent.click(trigger);
  const drawer = await screen.findByRole("dialog", { name: "Navigation menu" });
  return { trigger, drawer };
}

function focusableOutside(container: HTMLElement) {
  return Array.from(document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea")).filter(
    (element) => !container.contains(element),
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/products/categories")) {
        return json([]);
      }
      if (url.includes("/products")) {
        return json({ items: [], page: 1, page_size: 20, total: 0 });
      }
      return json(summary);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mobile navigation drawer", () => {
  it("moves focus inside, makes the page behind it inert, and restores focus on Escape", async () => {
    renderAt("/");
    const { trigger, drawer } = await openDrawer();

    expect(drawer).toHaveAttribute("open");
    expect(drawer).toContainElement(document.activeElement as HTMLElement);
    expect(document.activeElement?.textContent).toBe("Overview");
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    expect(drawer.closest("[inert]")).toBeNull();
    const background = focusableOutside(drawer);
    expect(background).toContain(trigger);
    expect(background.length).toBeGreaterThan(3);
    for (const element of background) {
      expect(element.closest("[inert]")).not.toBeNull();
    }

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Navigation menu" })).not.toBeInTheDocument());
    expect(document.activeElement).toBe(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector("[inert]")).toBeNull();
  });

  it("closes from the native cancel event and after navigating with a drawer link", async () => {
    renderAt("/");
    const first = await openDrawer();
    fireEvent(first.drawer, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.activeElement).toBe(first.trigger);

    const second = await openDrawer();
    fireEvent.click(within(second.drawer).getByRole("link", { name: "Products" }));
    expect(await screen.findByRole("heading", { name: "Products" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Navigation menu" })).not.toBeInTheDocument();
    expect(document.querySelector("[inert]")).toBeNull();
  });
});

describe("dialog focus", () => {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open dialog
        </button>
        <Dialog open={open} title="Confirm change" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        </Dialog>
      </>
    );
  }

  it("returns focus to the element that opened it, after a button or Escape", async () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open dialog" });

    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Confirm change" });
    expect(dialog).toHaveAttribute("open");
    const done = within(dialog).getByRole("button", { name: "Done" });
    done.focus();
    fireEvent.click(done);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.activeElement).toBe(opener);

    opener.focus();
    fireEvent.click(opener);
    const again = await screen.findByRole("dialog", { name: "Confirm change" });
    within(again).getByRole("button", { name: "Done" }).focus();
    fireEvent(again, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.activeElement).toBe(opener);
  });
});

describe("route focus", () => {
  it("leaves focus alone on the first load and moves it to the new heading after navigation", async () => {
    renderAt("/products");
    const products = await screen.findByRole("heading", { name: "Products" });
    expect(document.activeElement).not.toBe(products);

    fireEvent.click(screen.getAllByRole("link", { name: "Overview" })[0]);
    const overview = await screen.findByRole("heading", { name: "Overview" });
    await waitFor(() => expect(document.activeElement).toBe(overview));
  });
});
