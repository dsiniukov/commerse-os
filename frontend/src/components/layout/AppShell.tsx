import { LayoutDashboard, Menu, Package, ScrollText, ShoppingCart, X } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";

const DESKTOP_QUERY = "(min-width: 1100px)";

const navigation: Array<{
  to: string;
  label: string;
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  end: boolean;
}> = [
  { to: "/", label: "Overview", icon: LayoutDashboard, end: true },
  { to: "/products", label: "Products", icon: Package, end: false },
  { to: "/orders", label: "Orders", icon: ShoppingCart, end: false },
  { to: "/activity", label: "Activity", icon: ScrollText, end: false },
];

const titles: Record<string, string> = {
  "/": "Overview",
  "/products": "Products",
  "/orders": "Orders",
  "/orders/new": "Create order",
  "/activity": "Activity",
};

function Brand() {
  return (
    <div className="flex items-center gap-3">
      <svg aria-hidden viewBox="0 0 48 48" className="h-9 w-9">
        <rect width="48" height="48" rx="12" fill="#2563eb" />
        <g fill="none" stroke="#fff" strokeWidth="2.5" strokeLinejoin="round">
          <path d="m24 8 13 7.5v15L24 38l-13-7.5v-15Z" />
          <path d="m11 15.5 13 7.5 13-7.5M24 23v15M17 12l13 7.5" />
        </g>
      </svg>
      <div>
        <p className="text-sm font-semibold tracking-tight text-white">commerse-os</p>
        <p className="text-[11px] tracking-wide text-muted uppercase">Operations workspace</p>
      </div>
    </div>
  );
}

function NavItems({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <>
      {navigation.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          onClick={onNavigate}
          className={({ isActive }) =>
            `flex min-h-11 items-center gap-3 rounded-[8px] px-3 text-sm ${
              isActive ? "bg-primary text-white" : "text-muted hover:bg-raised hover:text-white"
            }`
          }
        >
          {({ isActive }) => (
            <>
              <item.icon aria-hidden className="h-4 w-4" />
              <span aria-current={isActive ? "page" : undefined}>{item.label}</span>
            </>
          )}
        </NavLink>
      ))}
    </>
  );
}

/**
 * The mobile navigation drawer is a modal dialog: showModal() puts it in the top layer,
 * focus moves to its first link, Escape or the scrim closes it, and AppShell marks the
 * rest of the page inert and returns focus to the "Open menu" trigger afterwards.
 */
function MobileNavDrawer({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const requestClose = useEffectEvent(() => onClose());

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) {
      return;
    }
    if (!node.open) {
      node.showModal();
    }
    node.querySelector<HTMLElement>("nav a")?.focus();
    function onCancel(event: Event) {
      event.preventDefault();
      requestClose();
    }
    node.addEventListener("cancel", onCancel);
    // The drawer is hidden at desktop width; never leave an invisible modal open.
    const desktop = typeof window.matchMedia === "function" ? window.matchMedia(DESKTOP_QUERY) : null;
    function onDesktop(event: MediaQueryListEvent) {
      if (event.matches) {
        requestClose();
      }
    }
    desktop?.addEventListener("change", onDesktop);
    return () => {
      node.removeEventListener("cancel", onCancel);
      desktop?.removeEventListener("change", onDesktop);
      if (node.open) {
        node.close();
      }
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label="Navigation menu"
      data-cy="mobile-nav-drawer"
      className="nav-drawer motion-enter min-[1100px]:hidden"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
      onClick={(event) => {
        // A click on the dialog box itself, outside the panel content, is the scrim.
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex h-full flex-col p-4">
        <div className="flex items-center justify-between">
          <Brand />
          <button type="button" className="min-h-11 min-w-11 text-muted" aria-label="Close menu" onClick={onClose}>
            <X aria-hidden className="mx-auto h-5 w-5" />
          </button>
        </div>
        <nav aria-label="Primary" className="mt-6 flex flex-col gap-1">
          <NavItems onNavigate={onClose} />
        </nav>
      </div>
    </dialog>
  );
}

/** How long a route change waits for the new page heading before giving up. */
const HEADING_WAIT_MS = 5000;

export function AppShell() {
  const location = useLocation();
  // The drawer belongs to the page it was opened on. Navigating away closes it for good,
  // so returning to that page later does not reopen it.
  const [menuPath, setMenuPath] = useState<string | null>(null);
  if (menuPath !== null && menuPath !== location.pathname) {
    setMenuPath(null);
  }
  const open = menuPath === location.pathname;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const title = location.pathname.startsWith("/orders/")
    ? location.pathname === "/orders/new"
      ? "Create order"
      : "Order details"
    : (titles[location.pathname] ?? "Not found");

  // After an in-app route change, move focus to the new page heading so keyboard and
  // screen-reader users start at the new content. The first load keeps the browser's
  // default focus: moving it there would only draw a focus ring on the heading.
  const firstPath = useRef<string | null>(location.pathname);
  useEffect(() => {
    if (firstPath.current === location.pathname) {
      return;
    }
    firstPath.current = null;
    const main = document.querySelector("main");
    function focusHeading(): boolean {
      // Never pull focus away from something the user has already moved to in the page.
      const active = document.activeElement;
      if (active && active !== document.body && main?.contains(active)) {
        return true;
      }
      const heading = main?.querySelector("h1");
      if (!(heading instanceof HTMLElement)) {
        return false;
      }
      heading.setAttribute("tabindex", "-1");
      heading.focus();
      return true;
    }
    if (focusHeading() || !main) {
      return;
    }
    // Some pages render their heading only after their data loads.
    const observer = new MutationObserver(() => {
      if (focusHeading()) {
        observer.disconnect();
      }
    });
    observer.observe(main, { childList: true, subtree: true });
    const timer = window.setTimeout(() => observer.disconnect(), HEADING_WAIT_MS);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [location.pathname]);

  // Runs after the drawer unmounts and the page is no longer inert, so the trigger can
  // take focus. A route change that closed the drawer then moves focus to the new h1.
  useLayoutEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  return (
    <div className="min-h-screen bg-canvas text-ink" data-cy="app-shell">
      <aside inert={open} className="fixed inset-y-0 left-0 hidden w-60 flex-col border-r border-line bg-shell px-4 py-6 min-[1100px]:flex">
        <Brand />
        <p className="mt-8 px-3 text-[11px] tracking-wide text-muted uppercase">Workspace</p>
        <nav aria-label="Primary" data-cy="main-nav" className="mt-3 flex flex-col gap-1">
          <NavItems />
        </nav>
        <div className="mt-auto rounded-[12px] border border-line px-3 py-3 text-xs text-muted">
          <p className="font-medium text-ink">Demo workspace</p>
          <p className="mt-1">Local demonstration. Do not expose this stack to the public internet.</p>
        </div>
      </aside>
      {open ? <MobileNavDrawer onClose={() => setMenuPath(null)} /> : null}
      <div inert={open} className="min-[1100px]:pl-60">
        <header className="flex h-14 items-center justify-between border-b border-line px-4 min-[1100px]:h-[68px] min-[1100px]:px-8">
          <div className="flex items-center gap-3">
            <button
              ref={triggerRef}
              type="button"
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[8px] border border-line min-[1100px]:hidden"
              aria-label="Open menu"
              aria-haspopup="dialog"
              aria-expanded={open}
              data-cy="mobile-nav"
              onClick={() => setMenuPath(location.pathname)}
            >
              <Menu aria-hidden className="h-5 w-5" />
            </button>
            <p className="text-sm text-muted">Workspace / {title}</p>
          </div>
          <span className="rounded-full border border-warning/30 bg-warning/10 px-3 py-1 text-xs text-warning">
            Local demo
          </span>
        </header>
        <main className="px-4 py-6 min-[768px]:px-6 min-[1100px]:px-8">
          <div className="mx-auto max-w-[1550px]">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
