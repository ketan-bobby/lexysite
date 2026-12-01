import { useEffect, useState } from "react";
import type { AtsStageObservation } from "@workspace/api-client-react";

const LABELS: Record<AtsStageObservation["state"], string> = {
  current: "Verified saved observation within 24h (not live)",
  stale: "Stale: last successful observation is at least 24h old",
  missing: "Missing: no stage supplied or record not returned at the latest saved check",
  revoked: "Read access revoked or no longer approved; saved stage hidden",
  scope_required: "Additional fields require explicit employer-approved read scope",
  unknown: "Stage freshness unknown",
};

export function WorkflowAtsObservation({ value }: { value: AtsStageObservation }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const observed = value.observedAt ? Date.parse(value.observedAt) : NaN;
  const state =
    value.state === "current"
      ? !Number.isFinite(observed) || observed > now
        ? "unknown"
        : now - observed >= 24 * 60 * 60 * 1000
          ? "stale"
          : "current"
      : value.state;
  const hidden = state === "revoked" || state === "scope_required";
  const fmt = (v: string | null) =>
    v && Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleString() : "unknown";
  return (
    <div className="rounded-md border border-border p-2 space-y-1" aria-label="Read-only ATS stage">
      <p className="font-medium">ATS stage observation · read-only</p>
      <p role="status">{LABELS[state]}</p>
      {!hidden && (
        <>
          <p>
            {value.provider ?? "Provider not available"} ·{" "}
            {state === "missing" ? "Last-known stage" : "Stage"}:{" "}
            <span>{value.stageLabel ?? "Not supplied"}</span>
          </p>
          <p className="text-muted-foreground">
            Stage observed: {fmt(value.observedAt)} · Latest saved check: {fmt(value.checkedAt)}
          </p>
        </>
      )}
      <p className="text-muted-foreground">
        Saved selected-record data, not a live ATS check or a Lexy hiring stage. Provider labels do
        not confirm offer acceptance or employment. No stage, outcome, employee flag, fee, message
        or offer is changed. Disconnecting does not release external stage ownership.
      </p>
    </div>
  );
}
