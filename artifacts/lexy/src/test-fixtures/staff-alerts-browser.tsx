/** Development-only entry: all network responses are supplied by the isolated runner. */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router, Route, Switch } from "wouter";
import { ThemeProvider } from "next-themes";
import { AuthProvider } from "../lib/auth-context";
import { TooltipProvider } from "../components/ui/tooltip";
import { TourProvider } from "../lib/tour/TourProvider";
import { tours } from "../lib/tour/tours";
import { AppLayout } from "../components/layout/AppLayout";
import StaffNotifications from "../pages/notifications";
import PortalNotifications from "../pages/portal/notifications";
import OfferInbox from "../pages/recruiter/offer-inbox";
import "../index.css";

export function mountStaffAlertsFixture(host: HTMLElement) {
  if (!import.meta.env.DEV) throw new Error("Development fixture only");
  // Avoid opening unrelated onboarding overlays in this narrowly scoped fixture.
  Object.keys(tours).forEach((id) => localStorage.setItem(`lexy:tour:${id}`, "1"));
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, gcTime: Infinity },
      mutations: { retry: false },
    },
  });
  const root = createRoot(host);
  root.render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <ThemeProvider attribute="class" defaultTheme="light">
          <TooltipProvider>
            <Router base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
              <TourProvider>
                <Switch>
                  <Route path="/notifications" component={StaffNotifications} />
                  <Route path="/portal/notifications" component={PortalNotifications} />
                  <Route path="/offer-inbox" component={OfferInbox} />
                  <Route>
                    <AppLayout>
                      <p data-testid="fixture-destination">Synthetic destination</p>
                    </AppLayout>
                  </Route>
                </Switch>
              </TourProvider>
            </Router>
          </TooltipProvider>
        </ThemeProvider>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return {
    // Keep the same QueryClient across actor changes, as in the actual app.
    switchActor: (actor: unknown) => client.setQueryData(["auth/me"], actor),
    isFetching: () => client.isFetching(),
    unmount: () => root.unmount(),
    dispose: () => client.clear(),
  };
}
