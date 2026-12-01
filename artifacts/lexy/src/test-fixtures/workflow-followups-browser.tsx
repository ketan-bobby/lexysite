/** Isolated browser entry; never mounted by the application router. */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PlannedCandidateWorkflow } from "@workspace/api-client-react";
import { WorkflowFollowUps } from "../components/jobs/WorkflowFollowUps";
import "../index.css";

export function mountFollowUpFixture(host: HTMLElement) {
  if (!import.meta.env.DEV) throw new Error("development-only fixture");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(host);
  // Only these workflow fields are read by this isolated component.
  const wf = {
    id: "fixture-workflow",
    status: "ready",
    stale: false,
    revision: 7,
  } as PlannedCandidateWorkflow;
  root.render(
    <QueryClientProvider client={client}>
      <main className="mx-auto max-w-3xl p-6">
        <WorkflowFollowUps wf={wf} jobId="fixture-job" canEdit canApprove />
      </main>
    </QueryClientProvider>,
  );
  return {
    refresh: () => client.invalidateQueries(),
    unmount: () => root.unmount(),
  };
}
