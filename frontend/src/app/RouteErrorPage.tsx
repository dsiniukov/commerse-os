import { Link } from "react-router-dom";

import { Button } from "../components/ui/Button";

/**
 * Friendly replacement for React Router's default error screen. It never renders the
 * error message or stack: those stay in the browser console for developers.
 */
export function RouteErrorPage({ standalone = false }: { standalone?: boolean }) {
  const content = (
    <section data-cy="route-error" role="alert" className="mx-auto max-w-xl rounded-[12px] border border-danger/40 bg-danger/10 p-6">
      <h1 className="text-[22px] leading-tight font-semibold">Something went wrong</h1>
      <p className="mt-2 text-sm text-muted">
        This page could not be displayed because of an unexpected error. Reload the page to try again, or return to the overview.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => window.location.reload()}>
          Reload page
        </Button>
        <Link to="/" reloadDocument={standalone} className="inline-flex min-h-11 items-center rounded-[8px] border border-line px-4 text-sm">
          Go to overview
        </Link>
      </div>
    </section>
  );
  if (!standalone) {
    return content;
  }
  return (
    <main className="min-h-screen bg-canvas px-4 py-10 text-ink">
      {content}
    </main>
  );
}
