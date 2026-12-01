import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OutlookBackgroundSync as SyncStatus } from "@workspace/api-client-react";
import { useAuth } from "@/lib/auth-context";
import { apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Link } from "wouter";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
async function syncRequest(path: string, body?: unknown): Promise<SyncStatus> {
  const response = await apiFetch(
    `${BASE}/api/outlook-calendar${path}`,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || "Synchronization status is unavailable.");
  if (
    typeof value.enabled !== "boolean" ||
    typeof value.state !== "string" ||
    !Array.isArray(value.links)
  )
    throw new Error("Synchronization returned an invalid status. Refresh before continuing.");
  return value;
}
const labels: Record<string, string> = {
  not_enabled: "Not enabled",
  active: "Active",
  pending: "Checking an uncertain update",
  paused: "Paused",
  review_required: "Human review required",
  cancelled: "Cancelled — will not recreate",
  completed: "Completed — no further changes",
  reconnect_required: "Reconnect or restore access",
  retrying: "Temporarily unavailable — retry scheduled",
  detached: "Detached from the previous mailbox",
};
const guidance: Record<string, string> = {
  concurrent_changes:
    "Both Lexy and Outlook changed. Review both times, align them deliberately, then re-enable this hold.",
  uncertain_write:
    "A previous update was not confirmed. Check Outlook, align both times using the explicit controls, then re-enable.",
  meeting_requires_review:
    "This event has guests, recurrence, or another organizer. Manage it deliberately in Outlook.",
  invitation_requires_review:
    "This interview has a controlled invitation. Use the invitation change controls instead.",
  mailbox_changed:
    "The mailbox or organization changed. The old consent cannot transfer to the new account.",
};

/** Reused in Settings and the existing per-schedule hold dialog. */
export function OutlookBackgroundSync({
  scheduleId,
  version,
  onUpdate,
}: {
  scheduleId?: string;
  version?: string;
  onUpdate?: () => void;
}) {
  const { user } = useAuth();
  const cache = useQueryClient();
  const key = ["outlook-calendar", "background-sync", user?.id];
  const query = useQuery({
    queryKey: key,
    queryFn: () => syncRequest("/sync"),
    enabled: Boolean(user),
    refetchInterval: 30_000,
    retry: false,
  });
  const mutation = useMutation({
    retry: false,
    mutationFn: ({ path, body }: { path: string; body: unknown }) => syncRequest(path, body),
    onSuccess: (value) => {
      cache.setQueryData(key, value);
      cache.invalidateQueries({ queryKey: ["outlook-calendar"] });
      onUpdate?.();
    },
    onError: () => {
      cache.invalidateQueries({ queryKey: key });
      onUpdate?.();
    },
  });
  const hidden = query.isError || query.failureCount > 0 || mutation.isError;
  const data = hidden ? undefined : query.data;
  const link = data?.links.find((row) => row.scheduleId === scheduleId);
  const blocked = mutation.isPending || query.isFetching || !data;
  function act(path: string, body: Record<string, unknown>, prompt: string) {
    if (!blocked && window.confirm(prompt))
      mutation.mutate({ path, body: { ...body, confirm: true } });
  }
  return (
    <section
      className="border rounded-md p-3 space-y-2 text-sm min-w-0 [&_button]:max-w-full [&_button]:h-auto [&_button]:whitespace-normal [&_button]:py-2"
      aria-label="Outlook background synchronization"
    >
      <h3 className="font-medium">Background personal-hold sync</h3>
      <p className="text-muted-foreground">
        Opt in per mailbox and per aligned hold. About once a minute, changes can move or cancel the
        saved interview in either direction. No candidate invitations are sent. Guest meetings and
        panels require separate human review.
      </p>
      {query.isPending && <p>Loading synchronization status…</p>}
      {(query.isError || mutation.isError) && (
        <p role="alert">
          {mutation.error?.message || query.error?.message} Status is unknown; refresh before making
          another change.
        </p>
      )}
      {data && (
        <>
          <p role="status">
            Mailbox: {labels[data.state] ?? "Needs review"}
            {scheduleId && (
              <> · This hold: {labels[link?.state ?? "not_enabled"] ?? "Needs review"}</>
            )}
          </p>
          <p className="text-muted-foreground">
            Last mailbox check:{" "}
            {data.checkedAt ? new Date(data.checkedAt).toLocaleString() : "not checked yet"}.
            {data.enabled && data.nextAttemptAt && (
              <> Next check due: {new Date(data.nextAttemptAt).toLocaleString()}.</>
            )}
          </p>
          {link && (
            <p className="text-muted-foreground">
              This hold last checked:{" "}
              {link.checkedAt ? new Date(link.checkedAt).toLocaleString() : "not checked yet"}.
            </p>
          )}
          {(link?.errorCode || data.errorCode) && (
            <p role="alert">
              {guidance[link?.errorCode || data.errorCode || ""] ??
                "Synchronization needs attention. Review the connection and both saved times before re-enabling."}
            </p>
          )}
          {!scheduleId &&
            data.links.some(
              (row) => row.state === "review_required" || row.state === "pending",
            ) && (
              <p role="alert">
                Some holds need review.{" "}
                <Link href="/recruiter/coordinator" className="underline">
                  Open Interview Coordinator
                </Link>{" "}
                and inspect their Outlook controls.
              </p>
            )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={blocked}
              onClick={() =>
                act(
                  "/sync",
                  { action: data.enabled ? "pause" : "enable" },
                  data.enabled
                    ? "Pause all background personal-hold synchronization? Existing events and interviews will remain."
                    : "Enable background sync for this connected mailbox? Only individually enrolled personal holds will sync. Changes may move or cancel saved interviews; no invitations are sent.",
                )
              }
            >
              {data.enabled ? "Pause mailbox sync" : "Enable / resume mailbox sync"}
            </Button>
            {data.enabled && (
              <Button
                size="sm"
                variant="outline"
                disabled={blocked}
                onClick={() =>
                  act(
                    "/sync",
                    { action: "check" },
                    "Check enrolled holds now? Safe changes may be applied. Uncertain writes will not be resent.",
                  )
                }
              >
                Check enrolled holds now
              </Button>
            )}
            {!data.enabled && (
              <Button
                size="sm"
                variant="outline"
                disabled={blocked}
                onClick={() =>
                  act(
                    "/sync",
                    { action: "reset" },
                    "Use the currently connected mailbox for new synchronization consent? All previously enrolled holds will be detached or remain terminal. No Outlook events or Lexy interview times will change. You must enable mailbox sync and review each hold again.",
                  )
                }
              >
                Use current mailbox afresh
              </Button>
            )}
            {scheduleId && version && (
              <Button
                size="sm"
                variant="outline"
                disabled={blocked || !data.enabled}
                onClick={() =>
                  act(
                    `/schedules/${encodeURIComponent(scheduleId)}/sync`,
                    {
                      enabled: link?.state !== "active" && link?.state !== "pending",
                      expectedVersion: version,
                    },
                    link?.state === "active" || link?.state === "pending"
                      ? "Pause background synchronization for this hold? No schedule or event will be deleted."
                      : "Enable this hold after reviewing and aligning both saved times? Future changes on either side may move or cancel this interview. Concurrent changes stop for human review.",
                  )
                }
              >
                {link?.state === "active" || link?.state === "pending"
                  ? "Pause this hold"
                  : "Enable / re-enable aligned hold"}
              </Button>
            )}
          </div>
        </>
      )}
      <Button
        size="sm"
        variant="ghost"
        disabled={query.isFetching || mutation.isPending}
        onClick={() => {
          mutation.reset();
          query.refetch();
          onUpdate?.();
        }}
      >
        Refresh sync status
      </Button>
    </section>
  );
}
