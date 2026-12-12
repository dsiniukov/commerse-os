import { Link } from "react-router-dom";

export function NotFoundPage() {
  return (
    <section>
      <h1 className="text-[28px] font-semibold" data-cy="page-title">Page not found</h1>
      <p className="mt-3 text-sm text-muted">That route is not part of commerse-os.</p>
      <Link to="/" className="mt-4 inline-flex min-h-11 items-center text-sm text-accent">Back to overview</Link>
    </section>
  );
}
