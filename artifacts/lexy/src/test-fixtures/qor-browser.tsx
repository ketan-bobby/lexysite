/** Development-only entry; never imported by application routes. */
import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { User } from "@workspace/api-client-react";
import { AuthProvider } from "../lib/auth-context";
import QorOperationsPage from "../pages/admin/qor";
import "../index.css";

// Only shared navigation is replaced by the isolated Vite harness. The QOR
// page, dialogs, auth provider, generated hooks and fetch mutator are real.
export function AppLayout({ children }: { children: ReactNode }) {
  return <div className="p-4">{children}</div>;
}

export function mountQorFixture(host: HTMLElement) {
  if (!import.meta.env.DEV) throw new Error("Development-only fixture");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const root = createRoot(host);
  root.render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <QorOperationsPage />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return {
    setIdentity: (user: User) => client.setQueryData(["auth/me"], user),
    refetch: () =>
      client.invalidateQueries({
        predicate: (q) => String(q.queryKey[0]).startsWith("/api/partner-review/"),
      }),
    privateCacheCount: () =>
      client
        .getQueryCache()
        .findAll({
          predicate: (q) => String(q.queryKey[0]).startsWith("/api/partner-review/"),
        })
        .filter((q) => q.state.data !== undefined).length,
  };
}
