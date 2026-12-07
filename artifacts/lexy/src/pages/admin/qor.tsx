/**
 * qor.tsx — tenant_admin-only QOR operations workspace (/qor).
 *
 * Partner-submitted interview requests become reviewed interviews. Every
 * state change is an explicit, confirmed operator action; nothing sends or
 * approves automatically. Server gates remain authoritative.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListQorOperations,
  getListQorOperationsQueryKey,
  useGetQorOperation,
  getGetQorOperationQueryKey,
  useControlQorOperation,
  type QorOperation,
  type QorOperationInput,
  type QorOperationInputAction,
  type GetQorOperationParams,
  type ControlQorOperation200,
} from "@workspace/api-client-react";
import {
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ShieldAlert,
  Inbox as InboxIcon,
  AlertTriangle,
} from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/lib/auth-context";
import { Button } from "@/components/ui/button";
import { CreateInterviewPlan } from "@/components/qor/CreateInterviewPlan";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Chip,
  StatusAxes,
  Section,
  Field,
  InboxRow,
  RowSkeleton,
  ConfirmAction,
  DeliveryState,
} from "@/components/qor/qor-ui";

const QOR_PREFIX = "/api/partner-review/v1/interview-requests";

const statusOf = (err: unknown): number | null =>
  err &&
  typeof err === "object" &&
  "status" in err &&
  typeof (err as { status: unknown }).status === "number"
    ? (err as { status: number }).status
    : null;

const isAuthFailure = (err: unknown) => [401, 403].includes(statusOf(err) ?? 0);

const errorText = (err: unknown) => {
  const data =
    err && typeof err === "object" && "data" in err ? (err as { data: unknown }).data : null;
  if (
    data &&
    typeof data === "object" &&
    "error" in data &&
    typeof (data as { error: unknown }).error === "string"
  ) {
    return (data as { error: string }).error;
  }
  return err instanceof Error ? err.message : "Request failed";
};

type Pending =
  | {
      action: "prepare";
      reviewHash: string;
      jobId: string;
      candidateId: string;
      planId: string;
      planTitle: string;
    }
  | { action: "send_invitation"; reviewHash: string; recipient: string }
  | { action: "release_invitation"; reviewHash: string; recipient: string }
  | { action: "record_invitation_sent"; reviewHash: string; recipient: string }
  | {
      action: "approve_report";
      reviewHash: string;
      expectedVersion: number;
      report: Record<string, unknown>;
    }
  | { action: "withdraw_report"; expectedVersion: number };

export default function QorOperationsPage() {
  const { user } = useAuth();
  const identity = `${user?.id ?? ""}:${user?.tenantId ?? ""}:${user?.role ?? ""}`;
  return (
    <QorOperationsInbox
      key={identity}
      identity={identity}
      allowed={user?.role === "tenant_admin"}
    />
  );
}

function QorOperationsInbox({ identity, allowed }: { identity: string; allowed: boolean }) {
  const queryClient = useQueryClient();
  const [accessLost, setAccessLost] = useState(false);

  const [cursorStack, setCursorStack] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const purgeQor = () =>
    queryClient.removeQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith(QOR_PREFIX),
    });

  // Identity change: drop every cached QOR payload and local selection.
  useEffect(() => {
    purgeQor();
    setCursorStack([]);
    setSelectedId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity]);

  const after = cursorStack[cursorStack.length - 1];
  const listParams = after ? { after } : undefined;
  const list = useListQorOperations(listParams, {
    query: {
      queryKey: [...getListQorOperationsQueryKey(listParams), identity],
      enabled: allowed && !accessLost,
      retry: false,
      staleTime: 0,
      gcTime: 0,
    },
  });

  const authBlocked = !allowed || accessLost || isAuthFailure(list.error);
  useEffect(() => {
    if (isAuthFailure(list.error)) setAccessLost(true);
  }, [list.error]);
  useEffect(() => {
    if (accessLost) {
      purgeQor();
      setSelectedId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessLost]);

  const items = authBlocked ? [] : (list.data?.items ?? []);

  return (
    <AppLayout>
      <div className="mx-auto max-w-[1500px] space-y-4">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="stat-label">Partner interview requests</p>
            <h1 className="page-title mt-1">QOR operations</h1>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              Review automatically matched or drafted work orders and candidates. Choose an
              interview plan, then approve invitations and report sharing.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => !authBlocked && list.refetch()}
            disabled={authBlocked || list.isFetching}
            data-testid="button-reload-inbox"
          >
            <RefreshCw
              className={list.isFetching ? "mr-1.5 h-3.5 w-3.5 animate-spin" : "mr-1.5 h-3.5 w-3.5"}
            />{" "}
            Reload
          </Button>
        </header>

        {authBlocked ? (
          <div
            className="rounded-2xl border border-destructive/30 bg-destructive/5 p-8 text-center"
            data-testid="status-qor-forbidden"
          >
            <ShieldAlert className="mx-auto h-8 w-8 text-destructive" />
            <h2 className="mt-2 text-base font-semibold">Access not permitted</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Your session is not authorized for QOR operations. Cached request data has been
              cleared.
            </p>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-[340px_minmax(0,1fr)]">
            <aside className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card md:max-h-[calc(100dvh-180px)]">
              <div className="flex items-center justify-between border-b border-border px-3 py-2">
                <span className="stat-label">
                  Inbox{cursorStack.length > 0 ? ` · page ${cursorStack.length + 1}` : ""}
                </span>
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    aria-label="Previous page"
                    data-testid="button-page-prev"
                    disabled={cursorStack.length === 0 || list.isFetching}
                    onClick={() => setCursorStack((s) => s.slice(0, -1))}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    aria-label="Next page"
                    data-testid="button-page-next"
                    disabled={!list.data?.nextCursor || list.isFetching}
                    onClick={() =>
                      list.data?.nextCursor && setCursorStack((s) => [...s, list.data!.nextCursor!])
                    }
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto">
                {list.isLoading ? (
                  <>
                    {[0, 1, 2, 3, 4].map((i) => (
                      <RowSkeleton key={i} />
                    ))}
                  </>
                ) : list.isError ? (
                  <div className="p-5 text-center text-sm" data-testid="status-inbox-error">
                    <AlertTriangle className="mx-auto h-5 w-5 text-destructive" />
                    <p className="mt-2 text-muted-foreground">{errorText(list.error)}</p>
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-3"
                      onClick={() => list.refetch()}
                      data-testid="button-inbox-retry"
                    >
                      Retry
                    </Button>
                  </div>
                ) : items.length === 0 ? (
                  <div className="p-8 text-center" data-testid="status-inbox-empty">
                    <InboxIcon className="mx-auto h-6 w-6 text-faint" />
                    <p className="mt-2 text-sm font-medium">No partner requests</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Submitted applicants appear here once a partner records intake.
                    </p>
                  </div>
                ) : (
                  items.map((item) => (
                    <InboxRow
                      key={item.id}
                      item={item}
                      active={item.id === selectedId}
                      onSelect={() => setSelectedId(item.id)}
                    />
                  ))
                )}
              </div>
            </aside>

            <main className="min-w-0">
              {selectedId ? (
                <OperationDetail
                  key={`${identity}:${selectedId}`}
                  requestId={selectedId}
                  onAuthFailure={() => {
                    setAccessLost(true);
                    setSelectedId(null);
                  }}
                />
              ) : (
                <div className="flex h-full min-h-[320px] items-center justify-center rounded-2xl border border-dashed border-border p-8 text-center">
                  <div>
                    <p className="text-sm font-medium">Select a request</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Setup, preparation, invitation and report review open here.
                    </p>
                  </div>
                </div>
              )}
            </main>
          </div>
        )}
      </div>
    </AppLayout>
  );
}

function OperationDetail({
  requestId,
  onAuthFailure,
}: {
  requestId: string;
  onAuthFailure: () => void;
}) {
  const { user } = useAuth();
  const identity = `${user?.id ?? ""}:${user?.tenantId ?? ""}:${user?.role ?? ""}`;
  const queryClient = useQueryClient();
  const detail = useGetQorOperation(requestId, undefined, {
    query: {
      queryKey: [...getGetQorOperationQueryKey(requestId), identity],
      retry: false,
      staleTime: 0,
      gcTime: 0,
    },
  });

  const [planId, setPlanId] = useState<string>("");
  const [reviewing, setReviewing] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [manualShare, setManualShare] = useState<ControlQorOperation200 | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const op: QorOperation | undefined = detail.data;
  const setup = op?.setup;
  const binding: GetQorOperationParams | null =
    setup?.jobId && setup?.candidateId && planId
      ? { jobId: setup.jobId, candidateId: setup.candidateId, planId }
      : null;

  const review = useGetQorOperation(requestId, binding ?? undefined, {
    query: {
      queryKey: [...getGetQorOperationQueryKey(requestId, binding ?? undefined), identity],
      enabled: reviewing && !!binding,
      retry: false,
      staleTime: 0,
      gcTime: 0,
    },
  });

  useEffect(() => {
    if (isAuthFailure(detail.error) || isAuthFailure(review.error)) onAuthFailure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.error, review.error]);

  // Plan selection is cleared if the saved plan disappears.
  const plans = useMemo(() => setup?.plans ?? [], [setup]);
  useEffect(() => {
    if (planId && !plans.some((p) => p.id === planId)) {
      setPlanId("");
      setReviewing(false);
    }
  }, [plans, planId]);

  const refreshAll = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: [QOR_PREFIX] }),
      queryClient.invalidateQueries({
        predicate: (q) =>
          typeof q.queryKey[0] === "string" &&
          (q.queryKey[0] as string).startsWith(`${QOR_PREFIX}/${requestId}`),
      }),
    ]);

  const control = useControlQorOperation({ mutation: { retry: false } });

  const submit = (p: Pending) => {
    const data: QorOperationInput = { action: p.action as QorOperationInputAction, confirm: true };
    if (p.action === "prepare")
      Object.assign(data, {
        jobId: p.jobId,
        candidateId: p.candidateId,
        planId: p.planId,
        reviewHash: p.reviewHash,
      });
    if (
      p.action === "send_invitation" ||
      p.action === "release_invitation" ||
      p.action === "record_invitation_sent"
    )
      data.reviewHash = p.reviewHash;
    if (p.action === "approve_report")
      Object.assign(data, { reviewHash: p.reviewHash, expectedVersion: p.expectedVersion });
    if (p.action === "withdraw_report") data.expectedVersion = p.expectedVersion;
    setActionError(null);
    control.mutate(
      { requestId, data },
      {
        onSuccess: (res) => {
          setPending(null);
          if (p.action === "release_invitation") setManualShare(res);
          if (p.action === "prepare") setReviewing(false);
          void refreshAll();
        },
        onError: (err) => {
          setPending(null);
          if (isAuthFailure(err)) {
            onAuthFailure();
            return;
          }
          setActionError(`${errorText(err)} — state was refreshed; the action was not retried.`);
          void refreshAll();
        },
      },
    );
  };

  if (detail.isLoading) {
    return (
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton-shimmer h-32 rounded-2xl" />
        ))}
      </div>
    );
  }
  if (detail.isError || !op) {
    return (
      <div
        className="rounded-2xl border border-border bg-card p-6 text-center"
        data-testid="status-detail-error"
      >
        <AlertTriangle className="mx-auto h-5 w-5 text-destructive" />
        <p className="mt-2 text-sm text-muted-foreground">{errorText(detail.error)}</p>
        <Button
          size="sm"
          variant="outline"
          className="mt-3"
          onClick={() => detail.refetch()}
          data-testid="button-detail-retry"
        >
          Retry
        </Button>
      </div>
    );
  }

  const { request, status, invitation, reportReview } = op;
  const isDraft = (setup?.jobStatus ?? "").toLowerCase() === "draft";
  const preparation = reviewing && binding ? (review.data?.preparation ?? null) : null;
  const reviewConflict = statusOf(review.error) === 409;
  const planTitle = plans.find((p) => p.id === planId)?.title ?? "";
  const invitationDelivery = status.invitation.status;
  const deliveryState = invitationDelivery;
  const report = reportReview.report ?? null;
  const canApprove = !!report && !!reportReview.reviewHash;
  const invitationPlanTitle =
    invitation && typeof invitation.planTitle === "string" ? invitation.planTitle : null;

  return (
    <div className="space-y-3" data-testid={`detail-qor-${request.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-border bg-card p-4">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-bold tracking-tight">
            {setup?.candidateName ?? "Unlinked candidate"}
          </h2>
          <p className="truncate text-sm text-muted-foreground">{request.job.title}</p>
        </div>
        <div className="flex items-center gap-2">
          <StatusAxes status={status} id={request.id} />
          <Button
            variant="ghost"
            size="icon"
            aria-label="Refresh request"
            onClick={() => refreshAll()}
            data-testid="button-refresh-detail"
          >
            <RefreshCw className={detail.isFetching ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
          </Button>
        </div>
      </div>

      {actionError && (
        <div
          className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
          data-testid="status-action-error"
        >
          {actionError}
        </div>
      )}

      <div className="grid gap-3 xl:grid-cols-2">
        <Section title="Partner brief" testId="section-brief">
          <dl className="grid grid-cols-2 gap-3">
            <Field label="Application ref">{request.externalApplicationId}</Field>
            <Field label="Candidate ref">{request.externalCandidateId}</Field>
            <Field label="Selection ref">{request.selectionRef}</Field>
            <Field label="Job ref">{request.job.externalId}</Field>
            <Field label="Brief revision">{request.job.revision}</Field>
            <Field label="Approval ref">{request.job.approvalRef}</Field>
          </dl>
          <p className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-3 text-xs leading-relaxed">
            {request.job.brief}
          </p>
        </Section>

        <Section
          title="Setup"
          testId="section-setup"
          aside={
            setup?.jobStatus ? (
              <Chip tone={isDraft ? "caution" : "neutral"}>
                {setup.jobStatus.replace(/_/g, " ")}
              </Chip>
            ) : null
          }
        >
          <div className="space-y-2 text-sm">
            <div className="flex flex-wrap gap-2">
              {setup?.jobId ? (
                <Link
                  href={`/jobs/${setup.jobId}`}
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                  data-testid="link-work-order"
                >
                  Open work order <ExternalLink className="h-3 w-3" />
                </Link>
              ) : (
                <span className="text-muted-foreground">No work order linked</span>
              )}
              {setup?.candidateId && (
                <Link
                  href={`/candidates/${setup.candidateId}`}
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                  data-testid="link-candidate"
                >
                  Open candidate <ExternalLink className="h-3 w-3" />
                </Link>
              )}
            </div>
            {isDraft && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2 text-xs">
                The auto-created work order is a draft. Approve it on the work order page, then
                create an interview plan here before preparing.
              </p>
            )}
            {setup?.jobId && status.interview.status === "awaiting_review" && !isDraft && (
              <CreateInterviewPlan
                key={setup.jobId}
                jobId={setup.jobId}
                onAuthFailure={onAuthFailure}
                onCreated={async (createdPlanId) => {
                  const result = await detail.refetch();
                  if (result.error) throw result.error;
                  if (!result.data?.setup?.plans?.some((plan) => plan.id === createdPlanId))
                    throw new Error("The saved plan is not visible yet. Reload this request.");
                  setReviewing(false);
                  setPlanId(createdPlanId);
                  void refreshAll();
                }}
              />
            )}
            <div>
              <span className="stat-label">Saved interview plan</span>
              {plans.length === 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  No saved plans on this work order yet. Approve the work order if needed, then use
                  Create interview plan above.
                </p>
              ) : (
                <Select
                  value={planId}
                  onValueChange={(v) => {
                    setPlanId(v);
                    setReviewing(false);
                  }}
                >
                  <SelectTrigger className="mt-1 h-9" data-testid="select-plan">
                    <SelectValue placeholder="Choose a saved plan" />
                  </SelectTrigger>
                  <SelectContent>
                    {plans.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={!binding}
              onClick={() => setReviewing(true)}
              data-testid="button-review-preparation"
            >
              Review preparation
            </Button>
            {!binding && (
              <p className="text-xs text-muted-foreground">
                {plans.length === 0
                  ? "Review preparation becomes available after a plan is saved and selected."
                  : "Select a saved interview plan to enable Review preparation."}
              </p>
            )}
          </div>
        </Section>
      </div>

      {reviewing && binding && (
        <Section title="Preparation review" testId="section-preparation">
          {review.isLoading ? (
            <div className="skeleton-shimmer h-24 rounded-lg" />
          ) : reviewConflict ? (
            <p className="text-sm text-muted-foreground" data-testid="status-preparation-conflict">
              Preparation cannot be reviewed yet: {errorText(review.error)}. Resolve it on the work
              order, then review again.
            </p>
          ) : review.isError ? (
            <div className="text-sm">
              <p className="text-muted-foreground">{errorText(review.error)}</p>
              <Button size="sm" variant="outline" className="mt-2" onClick={() => review.refetch()}>
                Retry
              </Button>
            </div>
          ) : preparation ? (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-3">
                <Field label="Plan">{preparation.planTitle}</Field>
                <Field label="Language">{preparation.language}</Field>
              </dl>
              <ol className="list-decimal space-y-1 pl-5 text-sm">
                {preparation.questions.map((q, i) => (
                  <li key={i}>
                    {typeof q.text === "string"
                      ? q.text
                      : typeof q.question === "string"
                        ? q.question
                        : JSON.stringify(q)}
                  </li>
                ))}
              </ol>
              <Button
                size="sm"
                data-testid="button-prepare"
                onClick={() =>
                  setPending({
                    action: "prepare",
                    reviewHash: preparation.reviewHash,
                    jobId: binding.jobId!,
                    candidateId: binding.candidateId!,
                    planId: binding.planId!,
                    planTitle,
                  })
                }
              >
                Prepare interview
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No preparation is available for this binding.
            </p>
          )}
        </Section>
      )}

      <div className="grid gap-3 xl:grid-cols-2">
        <Section title="Invitation" testId="section-invitation">
          {invitation ? (
            <div className="space-y-3 text-sm">
              <dl className="grid grid-cols-2 gap-3">
                <Field label="Recipient">{invitation.recipient}</Field>
                {invitationPlanTitle && <Field label="Plan">{invitationPlanTitle}</Field>}
              </dl>
              <DeliveryState state={deliveryState} />
              <Button
                size="sm"
                data-testid="button-send-invitation"
                disabled={
                  control.isPending ||
                  detail.isFetching ||
                  !["not_sent", "ready_to_share"].includes(deliveryState)
                }
                onClick={() =>
                  setPending({
                    action: "send_invitation",
                    reviewHash: invitation.reviewHash,
                    recipient: invitation.recipient,
                  })
                }
              >
                Send invitation
              </Button>
              <div className="border-t border-border pt-3">
                <p className="stat-label">Manual sharing (optional)</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="button-release-invitation"
                    onClick={() =>
                      setPending({
                        action: "release_invitation",
                        reviewHash: invitation.reviewHash,
                        recipient: invitation.recipient,
                      })
                    }
                  >
                    Release link for manual sharing
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="button-record-sent"
                    onClick={() =>
                      setPending({
                        action: "record_invitation_sent",
                        reviewHash: invitation.reviewHash,
                        recipient: invitation.recipient,
                      })
                    }
                  >
                    Record manual send
                  </Button>
                </div>
                {manualShare?.roomUrl && (
                  <div
                    className="mt-2 rounded-lg bg-muted/50 p-2 text-xs"
                    data-testid="text-room-url"
                  >
                    <div className="text-muted-foreground">
                      Share manually with {manualShare.recipient ?? invitation.recipient}:
                    </div>
                    <div className="mt-1 break-all font-mono">{manualShare.roomUrl}</div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Available after the interview is prepared.
            </p>
          )}
        </Section>

        <Section
          title="Report review"
          testId="section-report"
          aside={<Chip>Approval revision {reportReview.expectedVersion}</Chip>}
        >
          {canApprove ? (
            <div className="space-y-3">
              <ReportProjection report={report!} />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  data-testid="button-approve-report"
                  onClick={() =>
                    setPending({
                      action: "approve_report",
                      reviewHash: reportReview.reviewHash!,
                      expectedVersion: reportReview.expectedVersion,
                      report: report!,
                    })
                  }
                >
                  Approve this report
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No exact report projection is ready for approval.
            </p>
          )}
          {status.reportStatus === "approved" && (
            <Button
              size="sm"
              variant="outline"
              className="mt-3"
              data-testid="button-withdraw-report"
              onClick={() =>
                setPending({
                  action: "withdraw_report",
                  expectedVersion: reportReview.expectedVersion,
                })
              }
            >
              Withdraw approved report
            </Button>
          )}
        </Section>
      </div>

      <PendingDialog
        pending={pending}
        busy={control.isPending}
        onCancel={() => setPending(null)}
        onConfirm={submit}
      />
    </div>
  );
}

function ReportProjection({ report }: { report: Record<string, unknown> }) {
  return (
    <pre
      className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-3 font-mono text-[11px] leading-relaxed"
      data-testid="text-report-projection"
    >
      {JSON.stringify(report, null, 2)}
    </pre>
  );
}

function PendingDialog({
  pending,
  busy,
  onCancel,
  onConfirm,
}: {
  pending: Pending | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (p: Pending) => void;
}) {
  const copy = pending ? dialogCopy(pending) : null;
  return (
    <ConfirmAction
      open={!!pending}
      title={copy?.title ?? ""}
      description={copy?.description ?? ""}
      acknowledgement={copy?.ack ?? ""}
      confirmLabel={copy?.confirm ?? "Confirm"}
      destructive={pending?.action === "withdraw_report"}
      pending={busy}
      onCancel={onCancel}
      onConfirm={() => pending && onConfirm(pending)}
    >
      {pending?.action === "approve_report" ? (
        <ReportProjection report={pending.report} />
      ) : (
        copy?.body
      )}
    </ConfirmAction>
  );
}

function dialogCopy(p: Pending): {
  title: string;
  description: string;
  ack: string;
  confirm: string;
  body?: string;
} {
  switch (p.action) {
    case "prepare":
      return {
        title: "Prepare interview",
        description: "Binds this request to the reviewed plan and question set.",
        ack: "I reviewed the preparation shown for this exact work order, candidate and plan.",
        confirm: "Prepare",
        body: `Plan: ${p.planTitle}`,
      };
    case "send_invitation":
      return {
        title: "Send invitation",
        description:
          "Dispatches the reviewed invitation once. It will not be resent automatically.",
        ack: "I confirm the invitation should be sent to this recipient.",
        confirm: "Send invitation",
        body: `Recipient: ${p.recipient}`,
      };
    case "release_invitation":
      return {
        title: "Release for manual sharing",
        description:
          "Returns the interview link so staff can share it outside Lexy. Nothing is sent.",
        ack: "I will share this link manually.",
        confirm: "Release link",
        body: `Recipient: ${p.recipient}`,
      };
    case "record_invitation_sent":
      return {
        title: "Record manual send",
        description:
          "Staff attestation only. This records that a person sent the invitation manually; it is not provider confirmation.",
        ack: "I personally confirm the invitation was sent manually.",
        confirm: "Record manual send",
        body: `Recipient: ${p.recipient}`,
      };
    case "approve_report":
      return {
        title: "Approve report",
        description: `Approves exactly the projection below for partner release. Current approval revision: ${p.expectedVersion}.`,
        ack: "I reviewed this exact projection and approve its release.",
        confirm: "Approve report",
      };
    case "withdraw_report":
      return {
        title: "Withdraw report",
        description: `Withdraws the approved report from partner access. Current approval revision: ${p.expectedVersion}.`,
        ack: "I confirm the approved report should be withdrawn.",
        confirm: "Withdraw",
      };
  }
}
