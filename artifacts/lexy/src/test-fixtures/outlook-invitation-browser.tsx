/** Development-only mount; auth responses are synthetic and intercepted. */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { User } from "@workspace/api-client-react";
import { AuthProvider, useAuth } from "../lib/auth-context";
import { OutlookCandidateInvitation } from "../components/scheduling/OutlookCandidateInvitation";
import type { InvitationSchedule } from "../components/scheduling/outlook-invitation-state";
import "../index.css";

function Invitation({ schedule }: { schedule: InvitationSchedule }) {
  const { user, isLoading } = useAuth();
  return (
    <div data-testid="fixture-invitation-actor">
      {!isLoading && user ? (
        <>
          <span data-testid="fixture-invitation-ready">{user.id}</span>
          <OutlookCandidateInvitation schedule={schedule} />
        </>
      ) : null}
    </div>
  );
}

export function mountInvitationFixture(
  host: HTMLElement,
  initial: InvitationSchedule,
  actor: User,
) {
  if (!import.meta.env.DEV) throw new Error("Invitation fixture is development-only");
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  client.setQueryData(["auth/me"], actor);
  const root = createRoot(host);
  const render = (schedule: InvitationSchedule) =>
    root.render(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <Invitation schedule={schedule} />
        </AuthProvider>
      </QueryClientProvider>,
    );
  render(initial);
  return {
    snapshot: render,
    unmount() {
      root.unmount();
      client.clear();
    },
  };
}
