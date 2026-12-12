import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";

import { ToastProvider } from "../components/ui/Toast";
import { createQueryClient } from "./queryClient";
import { buildRoutes } from "./router";

function Boom(): never {
  throw new Error("render exploded at secret/internal/path.tsx:42");
}

describe("route error boundary", () => {
  it("shows a friendly page inside the shell without the error text or framework screen", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const memoryRouter = createMemoryRouter(buildRoutes([{ path: "/", element: <Boom /> }]), { initialEntries: ["/"] });
    render(
      <QueryClientProvider client={createQueryClient()}>
        <ToastProvider>
          <RouterProvider router={memoryRouter} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to overview" })).toHaveAttribute("href", "/");
    expect(screen.queryByText(/secret\/internal/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unexpected Application Error/)).not.toBeInTheDocument();
    // The shell, and with it navigation, is still there.
    expect(screen.getByText("commerse-os")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open menu" })).toBeInTheDocument();
    consoleError.mockRestore();
  });
});
