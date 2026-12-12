import { createBrowserRouter, type RouteObject } from "react-router-dom";

import { AppShell } from "../components/layout/AppShell";
import { ActivityPage } from "../features/activity/ActivityPage";
import { DashboardPage } from "../features/dashboard/DashboardPage";
import { NotFoundPage } from "../features/NotFoundPage";
import { CreateOrderPage } from "../features/orders/CreateOrderPage";
import { OrderDetailRoute } from "../features/orders/OrderDetailPage";
import { OrdersPage } from "../features/orders/OrdersPage";
import { ProductsPage } from "../features/products/ProductsPage";
import { RouteErrorPage } from "./RouteErrorPage";

export const pageRoutes: RouteObject[] = [
  { path: "/", element: <DashboardPage /> },
  { path: "/products", element: <ProductsPage /> },
  { path: "/orders", element: <OrdersPage /> },
  { path: "/orders/new", element: <CreateOrderPage /> },
  { path: "/orders/:id", element: <OrderDetailRoute /> },
  { path: "/activity", element: <ActivityPage /> },
  { path: "*", element: <NotFoundPage /> },
];

/**
 * A page that throws while rendering is caught inside the shell, so navigation keeps
 * working. The outer boundary covers a failure in the shell itself.
 */
export function buildRoutes(pages: RouteObject[] = pageRoutes): RouteObject[] {
  return [
    {
      element: <AppShell />,
      errorElement: <RouteErrorPage standalone />,
      children: [{ errorElement: <RouteErrorPage />, children: pages }],
    },
  ];
}

export const routes = buildRoutes();

export const router = createBrowserRouter(routes);
