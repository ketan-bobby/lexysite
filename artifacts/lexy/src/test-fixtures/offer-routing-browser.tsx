/** Development-only component fixture. All API traffic is intercepted by the runner. */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  getGetCandidateOfferRoutingQueryKey,
  getGetCandidateWorkflowOfferQueryKey,
  type OfferRoutingState,
  type ControlledOfferState,
} from "@workspace/api-client-react";
import { WorkflowOfferRouting } from "../components/jobs/WorkflowOfferRouting";
import "../index.css";

type Snapshot = { routingState: OfferRoutingState; offerState: ControlledOfferState };

export function mountRoutingFixture(
  host: HTMLElement,
  initial: Snapshot,
  jobId = "offer-ui-fixture-job",
  workflowId = "offer-ui-fixture-workflow",
) {
  if (!import.meta.env.DEV) throw new Error("Routing browser fixture is development-only");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(host);
  const render = (next: Snapshot, job = jobId, workflow = workflowId) => {
    client.setQueryData(getGetCandidateOfferRoutingQueryKey(job, workflow), next.routingState);
    client.setQueryData(getGetCandidateWorkflowOfferQueryKey(job, workflow), next.offerState);
    root.render(
      <QueryClientProvider client={client}>
        <div className="mx-auto max-w-3xl p-4">
          <WorkflowOfferRouting jobId={job} wf={{ id: workflow }} />
        </div>
      </QueryClientProvider>,
    );
  };
  render(initial);
  return {
    snapshot: render,
    switchContext: render,
    unmount: () => {
      root.unmount();
      client.clear();
    },
  };
}
