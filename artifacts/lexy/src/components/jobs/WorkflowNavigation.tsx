import { useEffect, useRef, type ReactNode } from "react";
import { Link } from "wouter";

export function jobDetailTab(search: string) {
  return new URLSearchParams(search).get("tab") || "intelligence";
}

export function OfferWorkflowLink({ jobId, workflowId }: { jobId: string; workflowId: string }) {
  return (
    <Link
      href={`/jobs/${encodeURIComponent(jobId)}?tab=overview&workflow=${encodeURIComponent(workflowId)}`}
      className="inline-block text-sm underline"
      data-testid="offer-inbox-open-work-order"
    >
      Open candidate workflow
    </Link>
  );
}

export function WorkflowDeepLinkTarget({
  selected,
  children,
}: {
  selected: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) return;
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [selected]);
  return (
    <div
      ref={ref}
      tabIndex={selected ? -1 : undefined}
      className={selected ? "scroll-mt-24 rounded-lg ring-2 ring-primary" : undefined}
      aria-label={selected ? "Selected candidate workflow" : undefined}
    >
      {children}
    </div>
  );
}
