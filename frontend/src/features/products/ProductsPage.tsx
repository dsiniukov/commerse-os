import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useSearchParams } from "react-router-dom";

import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Dialog";
import { controlClass, Field, filterControlClass } from "../../components/ui/Field";
import { Pagination } from "../../components/ui/Pagination";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/States";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { useToast } from "../../components/ui/useToast";
import { errorMessage } from "../../lib/api/errors";
import {
  adjustInventory,
  archiveProduct,
  createProduct,
  listCategories,
  listMovements,
  listProducts,
  queryKeys,
  updateProduct,
} from "../../lib/api/resources";
import type { Product, ProductQuery } from "../../lib/api/types";
import { formatTimestamp } from "../../lib/format";
import { decimalToCents, formatCents, formatMoney, MAX_PRICE_CENTS } from "../../lib/money";
import { formatCount, MAX_STOCK_QUANTITY, skuField, textField, wholeNumberField } from "../../lib/validation";

function readQuery(params: URLSearchParams): ProductQuery {
  return {
    page: Number(params.get("page") ?? "1") || 1,
    search: params.get("search") ?? "",
    category: params.get("category") ?? "",
    stockStatus: params.get("stock_status") ?? "",
    includeArchived: params.get("include_archived") === "true",
    sort: params.get("sort") ?? "name",
    direction: params.get("direction") ?? "asc",
  };
}

export function ProductsPage() {
  const [params, setParams] = useSearchParams();
  const query = readQuery(params);
  const [searchDraft, setSearchDraft] = useState(query.search);
  const writtenSearch = useRef(query.search);
  const [dialog, setDialog] = useState<"create" | "edit" | "stock" | "history" | "archive" | null>(null);
  const [selected, setSelected] = useState<Product | null>(null);
  const queryClient = useQueryClient();
  const toast = useToast();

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
      if (searchDraft) {
        next.set("search", searchDraft);
      } else {
        next.delete("search");
      }
      next.delete("page");
      setParams(next);
    }, 300);
    return () => window.clearTimeout(handle);
  }, [params, query.search, searchDraft, setParams]);

  const products = useQuery({
    queryKey: queryKeys.products(query),
    queryFn: ({ signal }) => listProducts(query, signal),
  });
  const categories = useQuery({
    queryKey: queryKeys.categories,
    queryFn: ({ signal }) => listCategories(signal),
  });

  function update(partial: Partial<ProductQuery>) {
    const next = new URLSearchParams(params);
    const merged = { ...query, ...partial };
    const write = (key: string, value: string) => {
      if (value) next.set(key, value);
      else next.delete(key);
    };
    write("search", merged.search);
    write("category", merged.category);
    write("stock_status", merged.stockStatus);
    write("sort", merged.sort === "name" ? "" : merged.sort);
    write("direction", merged.direction === "asc" ? "" : merged.direction);
    if (merged.includeArchived) next.set("include_archived", "true");
    else next.delete("include_archived");
    if (merged.page > 1) next.set("page", String(merged.page));
    else next.delete("page");
    setParams(next);
  }

  function refreshCatalog() {
    void queryClient.invalidateQueries({ queryKey: ["products"] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.categories });
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
  }

  return (
    <section className="motion-enter space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-semibold" data-cy="page-title">Products</h1>
          <p className="mt-2 text-sm text-muted">Manage the catalog, prices, and available inventory.</p>
        </div>
        <Button data-cy="product-add" variant="primary" onClick={() => { setSelected(null); setDialog("create"); }}>
          Add product
        </Button>
      </div>
      <div className="rounded-[12px] border border-line bg-surface">
        <div className="flex flex-wrap gap-2 border-b border-line p-4">
          <input
            data-cy="product-search"
            className={`${controlClass} min-w-56 flex-1`}
            value={searchDraft}
            placeholder="Search name or SKU"
            aria-label="Search name or SKU"
            onChange={(event) => setSearchDraft(event.target.value)}
          />
          <select className={filterControlClass} aria-label="Category" value={query.category} onChange={(event) => update({ category: event.target.value, page: 1 })}>
            <option value="">All categories</option>
            {(categories.data ?? []).map((category) => (
              <option key={category} value={category}>{category}</option>
            ))}
          </select>
          <select className={filterControlClass} aria-label="Stock status" value={query.stockStatus} onChange={(event) => update({ stockStatus: event.target.value, page: 1 })}>
            <option value="">All stock states</option>
            <option value="in_stock">In stock</option>
            <option value="low_stock">Low stock</option>
            <option value="out_of_stock">Out of stock</option>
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
            <option value="name:asc">Sort: name</option>
            <option value="price:asc">Sort: price</option>
            <option value="stock_quantity:asc">Sort: stock</option>
            <option value="created_at:desc">Sort: newest</option>
          </select>
          <label className="flex min-h-11 items-center gap-2 px-2 text-sm text-muted">
            <input
              type="checkbox"
              checked={query.includeArchived}
              onChange={(event) => update({ includeArchived: event.target.checked, page: 1 })}
            />
            Archived
          </label>
        </div>
        {products.isLoading ? <div className="p-4"><LoadingState label="Loading products" /></div> : null}
        {products.isError ? (
          <div className="p-4"><ErrorState message="The catalog could not be loaded." onRetry={() => void products.refetch()} /></div>
        ) : null}
        {products.data && products.data.items.length === 0 ? (
          <div className="p-4"><EmptyState title="No products" body="No products match these filters." /></div>
        ) : null}
        {products.data && products.data.items.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="text-[11px] tracking-wide text-muted uppercase">
                <tr>
                  <th className="px-4 py-3 font-medium">Product</th>
                  <th className="px-4 py-3 font-medium">Category</th>
                  <th className="px-4 py-3 font-medium">Unit price</th>
                  <th className="px-4 py-3 font-medium">Stock</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {products.data.items.map((product) => (
                  <tr key={product.id} className="border-t border-line">
                    <td className="px-4 py-3">
                      <p className="font-medium">{product.name}</p>
                      <p className="text-xs text-muted">{product.sku}</p>
                    </td>
                    <td className="px-4 py-3 text-muted">{product.category}</td>
                    <td className="px-4 py-3 tabular-nums">{formatMoney(product.price)}</td>
                    <td data-cy="product-stock" className="px-4 py-3 tabular-nums">{formatCount(product.stock_quantity)}</td>
                    <td className="px-4 py-3">
                      {product.is_active ? (
                        <StatusBadge kind="stock" value={product.stock_status} />
                      ) : (
                        <StatusBadge kind="stock" value="archived" />
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-2">
                        <Button onClick={() => { setSelected(product); setDialog("edit"); }}>Edit</Button>
                        <Button data-cy="product-stock-adjust" onClick={() => { setSelected(product); setDialog("stock"); }}>Stock</Button>
                        <Button data-cy="inventory-history" onClick={() => { setSelected(product); setDialog("history"); }}>History</Button>
                        {product.is_active ? (
                          <Button onClick={() => { setSelected(product); setDialog("archive"); }}>Archive</Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {products.data ? (
          <Pagination
            page={products.data.page}
            pageSize={products.data.page_size}
            total={products.data.total}
            onPage={(page) => update({ page })}
          />
        ) : null}
      </div>
      <ProductFormDialog
        open={dialog === "create" || dialog === "edit"}
        product={dialog === "edit" ? selected : null}
        onClose={() => setDialog(null)}
        onSaved={(message) => {
          setDialog(null);
          refreshCatalog();
          toast(message);
        }}
      />
      <StockDialog
        open={dialog === "stock"}
        product={selected}
        onClose={() => setDialog(null)}
        onSaved={() => {
          setDialog(null);
          refreshCatalog();
          toast("Stock updated");
        }}
      />
      <HistoryDialog open={dialog === "history"} product={selected} onClose={() => setDialog(null)} />
      <ArchiveDialog
        open={dialog === "archive"}
        product={selected}
        onClose={() => setDialog(null)}
        onArchived={() => {
          setDialog(null);
          refreshCatalog();
          toast("Product archived");
        }}
      />
    </section>
  );
}

// Mirrors the API: trimmed single-line text, NUMERIC(12,2) prices, and int4-safe stock.
const productSchema = z.object({
  sku: skuField(),
  name: textField("Name", 200),
  category: textField("Category", 80),
  price: z
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,2})?$/, "Use a price with up to two decimal places.")
    .refine((value) => (decimalToCents(value) ?? 0n) <= MAX_PRICE_CENTS, {
      message: `Price cannot exceed ${formatCents(MAX_PRICE_CENTS)}.`,
    }),
  stock_quantity: wholeNumberField({
    missing: "Enter the opening stock.",
    label: "Opening stock",
    min: 0,
    max: MAX_STOCK_QUANTITY,
  }),
});

type ProductFormValues = z.infer<typeof productSchema>;

function ProductFormDialog({
  open,
  product,
  onClose,
  onSaved,
}: {
  open: boolean;
  product: Product | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  return (
    <Dialog open={open} title={product ? "Edit product" : "Add product"} onClose={onClose}>
      {open ? (
        <ProductForm
          key={product?.id ?? "create"}
          product={product}
          onClose={onClose}
          onSaved={onSaved}
        />
      ) : null}
    </Dialog>
  );
}

function ProductForm({
  product,
  onClose,
  onSaved,
}: {
  product: Product | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [error, setError] = useState("");
  const form = useForm<ProductFormValues>({
    resolver: zodResolver(productSchema),
    defaultValues: {
      sku: product?.sku ?? "",
      name: product?.name ?? "",
      category: product?.category ?? "",
      price: product?.price ?? "",
      stock_quantity: 0,
    },
  });
  const mutation = useMutation({
    mutationFn: (values: ProductFormValues) => {
      if (product) {
        return updateProduct(product.id, {
          sku: values.sku,
          name: values.name,
          category: values.category,
          price: values.price,
        });
      }
      return createProduct(values);
    },
    onSuccess: () => onSaved(product ? "Product updated" : "Product created"),
    onError: (cause) => setError(errorMessage(cause, "The product could not be saved.")),
  });

  return (
    <form className="space-y-4" noValidate onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
      <Field label="SKU" hint="The server stores SKUs in uppercase." error={form.formState.errors.sku?.message}>
        <input data-cy="product-sku" className={controlClass} aria-invalid={form.formState.errors.sku ? true : undefined} {...form.register("sku")} />
      </Field>
      <Field label="Name" error={form.formState.errors.name?.message}>
        <input data-cy="product-name" className={controlClass} aria-invalid={form.formState.errors.name ? true : undefined} {...form.register("name")} />
      </Field>
      <Field label="Category" error={form.formState.errors.category?.message}>
        <input className={controlClass} aria-invalid={form.formState.errors.category ? true : undefined} {...form.register("category")} />
      </Field>
      <Field label="Price" hint="Decimal amount, for example 12.50." error={form.formState.errors.price?.message}>
        <input className={controlClass} inputMode="decimal" aria-invalid={form.formState.errors.price ? true : undefined} {...form.register("price")} />
      </Field>
      {product ? null : (
        <Field label="Opening stock" error={form.formState.errors.stock_quantity?.message}>
          <input
            className={controlClass}
            type="number"
            min={0}
            max={MAX_STOCK_QUANTITY}
            step={1}
            aria-invalid={form.formState.errors.stock_quantity ? true : undefined}
            {...form.register("stock_quantity", { valueAsNumber: true })}
          />
        </Field>
      )}
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button data-cy="product-save" variant="primary" type="submit" disabled={mutation.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}

const stockSaves = new Set<string>();

function StockDialog({
  open,
  product,
  onClose,
  onSaved,
}: {
  open: boolean;
  product: Product | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  return (
    <Dialog open={open} title="Adjust stock" onClose={onClose}>
      {product ? (
        <StockForm key={product.id} product={product} onClose={onClose} onSaved={onSaved} />
      ) : null}
    </Dialog>
  );
}

const stockSchema = z.object({
  quantity_delta: wholeNumberField({
    missing: "Enter a quantity change.",
    label: "Quantity change",
    min: -MAX_STOCK_QUANTITY,
    max: MAX_STOCK_QUANTITY,
  }).refine((value) => value !== 0, { message: "Quantity change cannot be zero." }),
  reason: textField("Reason", 200),
});

type StockFormValues = z.infer<typeof stockSchema>;

function StockForm({
  product,
  onClose,
  onSaved,
}: {
  product: Product;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [error, setError] = useState("");
  const form = useForm<StockFormValues>({
    resolver: zodResolver(stockSchema),
    defaultValues: { quantity_delta: 1, reason: "received" },
  });
  const delta = useWatch({ control: form.control, name: "quantity_delta" });
  // A preview from the displayed stock, which may be stale. The server decides.
  const estimate = Number.isSafeInteger(delta) ? product.stock_quantity + delta : null;
  const mutation = useMutation({
    mutationFn: (values: StockFormValues) => adjustInventory(product.id, values.quantity_delta, values.reason),
    onSuccess: () => {
      stockSaves.delete(product.id);
      onSaved();
    },
    onError: (cause) => {
      stockSaves.delete(product.id);
      setError(errorMessage(cause, "The adjustment was not saved."));
    },
  });
  const deltaError = form.formState.errors.quantity_delta?.message;
  const reasonError = form.formState.errors.reason?.message;

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={form.handleSubmit((values) => {
        if (stockSaves.has(product.id)) {
          return;
        }
        stockSaves.add(product.id);
        setError("");
        mutation.mutate(values);
      })}
    >
      <p className="text-sm text-muted">
        Current stock for {product.name} is {formatCount(product.stock_quantity)}. The movement is recorded as manual_adjustment.
      </p>
      <Field label="Quantity change" hint="Use a non-zero signed integer. Negative values remove stock." error={deltaError}>
        <input
          className={controlClass}
          type="number"
          step={1}
          min={-MAX_STOCK_QUANTITY}
          max={MAX_STOCK_QUANTITY}
          aria-invalid={deltaError ? true : undefined}
          {...form.register("quantity_delta", { valueAsNumber: true })}
        />
      </Field>
      <Field label="Reason" hint="Required by the API. The stored movement reason is always manual_adjustment." error={reasonError}>
        <input className={controlClass} aria-invalid={reasonError ? true : undefined} {...form.register("reason")} />
      </Field>
      <p className="text-sm">Estimated stock after save: {estimate === null ? "—" : formatCount(estimate)}</p>
      {estimate !== null && estimate < 0 ? (
        <p className="text-sm text-warning">This would take the displayed stock below zero. The server will reject it if stock is still {formatCount(product.stock_quantity)}.</p>
      ) : null}
      {estimate !== null && estimate > MAX_STOCK_QUANTITY ? (
        <p className="text-sm text-warning">This would exceed the {formatCount(MAX_STOCK_QUANTITY)} unit stock limit. The server will reject it.</p>
      ) : null}
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={mutation.isPending}>
          Save adjustment
        </Button>
      </div>
    </form>
  );
}

function HistoryDialog({ open, product, onClose }: { open: boolean; product: Product | null; onClose: () => void }) {
  const movements = useQuery({
    queryKey: queryKeys.movements(product?.id ?? "none"),
    queryFn: ({ signal }) => listMovements(product?.id ?? "", signal),
    enabled: open && Boolean(product),
  });
  return (
    <Dialog open={open} title="Inventory history" onClose={onClose}>
      {movements.isLoading ? <LoadingState label="Loading movements" /> : null}
      {movements.isError ? <ErrorState message="Movements could not be loaded." onRetry={() => void movements.refetch()} /> : null}
      {movements.data && movements.data.items.length === 0 ? <p className="text-sm text-muted">No movements yet.</p> : null}
      <ul className="space-y-3">
        {movements.data?.items.map((movement) => (
          <li key={movement.id} className="border-b border-line pb-3 text-sm">
            <p className="tabular-nums">{movement.quantity_delta > 0 ? `+${movement.quantity_delta}` : movement.quantity_delta}</p>
            <p className="text-muted">{movement.reason}</p>
            <p className="text-xs text-muted">{formatTimestamp(movement.created_at)}</p>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex justify-end">
        <Button onClick={onClose}>Close history</Button>
      </div>
    </Dialog>
  );
}

function ArchiveDialog({
  open,
  product,
  onClose,
  onArchived,
}: {
  open: boolean;
  product: Product | null;
  onClose: () => void;
  onArchived: () => void;
}) {
  const [error, setError] = useState("");
  const mutation = useMutation({
    mutationFn: () => archiveProduct(product?.id ?? ""),
    onSuccess: onArchived,
    onError: (cause) => setError(errorMessage(cause, "The product could not be archived.")),
  });
  return (
    <Dialog open={open} title="Archive product" onClose={onClose}>
      <p className="text-sm text-muted">Archived products stay in history and cannot be ordered. This does not delete the product.</p>
      {error ? <p role="alert" className="mt-3 text-sm text-danger">{error}</p> : null}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="danger" disabled={mutation.isPending} onClick={() => mutation.mutate()}>
          Archive {product?.sku}
        </Button>
      </div>
    </Dialog>
  );
}
