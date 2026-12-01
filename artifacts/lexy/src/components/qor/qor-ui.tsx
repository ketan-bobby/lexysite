/**
 * qor-ui.tsx — presentational building blocks for the /qor operations page.
 * No data fetching here; everything is driven by generated QOR types.
 */
import { useState, type ReactNode } from "react";
import type { QorInterviewStatus, QorOperationSummary } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";

type Tone = "neutral" | "info" | "good" | "caution" | "bad";

const toneClass: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground border-border",
  info: "bg-primary/10 text-primary border-primary/25",
  good: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
  caution: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30",
  bad: "bg-destructive/10 text-destructive border-destructive/30",
};

export function Chip({
  tone = "neutral",
  children,
  testId,
}: {
  tone?: Tone;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId}
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-4 whitespace-nowrap",
        toneClass[tone],
      )}
    >
      {children}
    </span>
  );
}

const human = (s: string) => s.replace(/_/g, " ");

function toneFor(value: string): Tone {
  if (["approved", "completed", "staff_reported_sent"].includes(value)) return "good";
  if (["needs_attention", "expired", "abandoned", "withdrawn"].includes(value)) return "bad";
  if (["awaiting_review", "ready_to_share", "processing"].includes(value)) return "caution";
  if (["prepared", "in_progress"].includes(value)) return "info";
  return "neutral";
}

/** Three independent status axes — never merged into one lifecycle. */
export function StatusAxes({
  status,
  compact = false,
  id,
}: {
  status: QorInterviewStatus;
  compact?: boolean;
  id: string;
}) {
  const axes: [string, string][] = [
    ["Invitation", status.invitation.status],
    ["Interview", status.interview.status],
    ["Report", status.reportStatus],
  ];
  return (
    <div className={cn("flex flex-wrap gap-1.5", !compact && "gap-3")}>
      {axes.map(([label, value]) => (
        <div key={label} className={cn(!compact && "flex flex-col gap-1")}>
          {!compact && <span className="stat-label">{label}</span>}
          <Chip tone={toneFor(value)} testId={`status-${label.toLowerCase()}-${id}`}>
            {compact ? `${label[0]}: ` : ""}
            {value === "staff_reported_sent" ? "staff reported sent (manual)" : human(value)}
          </Chip>
        </div>
      ))}
    </div>
  );
}

/** Delivery wording — careful not to overstate provider outcomes. */
export function deliveryCopy(state: string): { label: string; note: string; tone: Tone } {
  switch (state) {
    case "provider_accepted":
      return {
        label: "Accepted for delivery",
        note: "The provider accepted the message. This does not confirm it was delivered to the candidate.",
        tone: "info",
      };
    case "review_required":
      return {
        label: "Held for review",
        note: "Dispatch is held. It will not be resent automatically.",
        tone: "caution",
      };
    case "simulated":
      return {
        label: "Simulated",
        note: "Not a live delivery. No message reached the candidate.",
        tone: "neutral",
      };
    default:
      return { label: human(state), note: "", tone: "neutral" };
  }
}

export function DeliveryState({ state }: { state: string }) {
  const d = deliveryCopy(state);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="status-delivery">
      <Chip tone={d.tone}>{d.label}</Chip>
      {d.note && <span className="text-xs text-muted-foreground">{d.note}</span>}
    </div>
  );
}

export function Section({
  title,
  aside,
  children,
  testId,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section data-testid={testId} className="rounded-2xl border border-border bg-card p-4">
      <header className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="stat-label">{label}</dt>
      <dd className="mt-0.5 truncate font-mono text-xs text-foreground">{children}</dd>
    </div>
  );
}

export function InboxRow({
  item,
  active,
  onSelect,
}: {
  item: QorOperationSummary;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      data-testid={`row-qor-${item.id}`}
      aria-current={active ? "true" : undefined}
      className={cn(
        "w-full border-b border-border px-3 py-2.5 text-left transition-colors last:border-b-0",
        active ? "bg-primary/10" : "hover:bg-muted/60",
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-sm font-semibold">
          {item.candidateName ?? "Unlinked candidate"}
        </span>
        {item.jobStatus && (
          <Chip tone={item.jobStatus === "draft" ? "caution" : "neutral"}>
            {human(item.jobStatus)}
          </Chip>
        )}
      </div>
      <div className="mt-0.5 truncate text-xs text-muted-foreground">{item.jobTitle}</div>
      <div className="mt-0.5 truncate font-mono text-[10px] text-faint">
        {item.externalApplicationId}
      </div>
      <div className="mt-1.5">
        <StatusAxes status={item.status} compact id={item.id} />
      </div>
    </button>
  );
}

export function RowSkeleton() {
  return (
    <div className="space-y-2 border-b border-border px-3 py-3">
      <div className="skeleton-shimmer h-3 w-2/3 rounded" />
      <div className="skeleton-shimmer h-2.5 w-1/2 rounded" />
      <div className="skeleton-shimmer h-4 w-5/6 rounded-full" />
    </div>
  );
}

/**
 * Explicit confirmation dialog. The operator must tick the acknowledgement
 * before the action can be submitted. Nothing here runs automatically.
 */
export function ConfirmAction({
  open,
  title,
  description,
  acknowledgement,
  confirmLabel,
  pending,
  destructive,
  onCancel,
  onConfirm,
  children,
}: {
  open: boolean;
  title: string;
  description: string;
  acknowledgement: string;
  confirmLabel: string;
  pending: boolean;
  destructive?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const [ack, setAck] = useState(false);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(o) => {
        if (!o && !pending) {
          setAck(false);
          onCancel();
        }
      }}
    >
      <AlertDialogContent className="max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children && (
          <div className="max-h-64 overflow-auto rounded-lg border border-border bg-muted/40 p-3 text-xs">
            {children}
          </div>
        )}
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={ack}
            onCheckedChange={(v) => setAck(v === true)}
            data-testid="checkbox-confirm-ack"
            className="mt-0.5"
          />
          <span>{acknowledgement}</span>
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel
            disabled={pending}
            data-testid="button-confirm-cancel"
            onClick={() => setAck(false)}
          >
            Cancel
          </AlertDialogCancel>
          <Button
            data-testid="button-confirm-submit"
            variant={destructive ? "destructive" : "default"}
            disabled={!ack || pending}
            onClick={() => {
              onConfirm();
              setAck(false);
            }}
          >
            {pending ? "Submitting…" : confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
