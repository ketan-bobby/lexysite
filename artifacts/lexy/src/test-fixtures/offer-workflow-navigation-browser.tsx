/** Development-only composition of the real inbox link, tab resolver and workflow target. */
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useLocation, useSearch } from "wouter";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import {
  OfferWorkflowLink,
  WorkflowDeepLinkTarget,
  jobDetailTab,
} from "../components/jobs/WorkflowNavigation";
import "../index.css";

function NavigationFixture({ job, workflow }: { job: string; workflow: string }) {
  const [location] = useLocation();
  const search = useSearch();
  const [tab, setTab] = useState(jobDetailTab(search));
  useEffect(() => setTab(jobDetailTab(search)), [search]);
  const selected = new URLSearchParams(search).get("workflow");
  return (
    <div data-testid={`workflow-navigation-${workflow}`} className="p-4">
      {location.startsWith("/jobs/") ? (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="intelligence">Intelligence</TabsTrigger>
            <TabsTrigger value="overview">Overview</TabsTrigger>
          </TabsList>
          <TabsContent value="intelligence">Intelligence only</TabsContent>
          <TabsContent value="overview">
            {["other-workflow", workflow].map((id) => (
              <WorkflowDeepLinkTarget key={id} selected={selected === id}>
                <p data-testid={`navigation-row-${id}`}>{id}</p>
              </WorkflowDeepLinkTarget>
            ))}
          </TabsContent>
        </Tabs>
      ) : (
        <OfferWorkflowLink jobId={job} workflowId={workflow} />
      )}
    </div>
  );
}

export function mountOfferWorkflowNavigation(
  host: HTMLElement,
  _initial: unknown,
  job = "offer-ui-fixture-job",
  workflow = "offer-ui-fixture-workflow",
) {
  if (!import.meta.env.DEV) throw new Error("Navigation fixture is development-only");
  const root = createRoot(host);
  root.render(<NavigationFixture job={job} workflow={workflow} />);
  return { unmount: () => root.unmount() };
}
