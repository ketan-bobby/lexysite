import { useRef, useState } from "react";
import {
  useCreateInterviewPlan,
  type CreateInterviewPlanRequest,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Props = {
  jobId: string;
  onCreated: (planId: string) => Promise<void>;
  onAuthFailure: () => void;
};

/** Plan generation only: preparation, contact and disclosure remain separate. */
export function CreateInterviewPlan({ jobId, onCreated, onAuthFailure }: Props) {
  const [open, setOpen] = useState(false);
  const [interviewType, setInterviewType] =
    useState<NonNullable<CreateInterviewPlanRequest["interviewType"]>>("general");
  const [questionCount, setQuestionCount] = useState("8");
  const [language, setLanguage] = useState("en-US");
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const create = useCreateInterviewPlan({ mutation: { retry: false } });
  const inFlight = useRef(false);
  const busy = create.isPending || refreshing;
  const count = Number(questionCount);
  const valid = Number.isInteger(count) && count >= 1 && count <= 30 && !!language.trim();

  const generate = async () => {
    if (inFlight.current || busy || !valid || create.data) return;
    inFlight.current = true;
    setError(null);
    let savedId: string | undefined;
    try {
      const plan = await create.mutateAsync({
        data: { jobId, interviewType, questionCount: count, language: language.trim() },
      });
      savedId = plan.id;
      setRefreshing(true);
      await onCreated(plan.id);
    } catch (err) {
      const status = err && typeof err === "object" && "status" in err ? Number(err.status) : null;
      if (status === 401 || status === 403) {
        onAuthFailure();
        return;
      }
      const data = err && typeof err === "object" && "data" in err ? err.data : null;
      const message =
        data && typeof data === "object" && "error" in data && typeof data.error === "string"
          ? data.error
          : err instanceof Error
            ? err.message
            : "Plan generation could not be confirmed.";
      setError(
        savedId
          ? "The plan was saved, but refreshing failed. Reload this request to select it; do not generate another plan."
          : `${message} Nothing was automatically retried. Reload and check saved plans before trying again.`,
      );
    } finally {
      inFlight.current = false;
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-3" data-testid="qor-create-plan">
      <Button
        size="sm"
        variant="outline"
        onClick={() => setOpen(!open)}
        disabled={busy}
        aria-expanded={open}
        aria-controls="qor-plan-form"
        data-testid="button-create-plan"
      >
        {open ? "Close plan creator" : "Create interview plan"}
      </Button>
      {open && (
        <form
          id="qor-plan-form"
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void generate();
          }}
        >
          <p className="text-xs text-muted-foreground">
            Generate and save questions using this work order. This uses AI generation. It does not
            create an interview session or send an invitation. Review the questions before
            preparing.
          </p>
          <div className="space-y-1">
            <Label htmlFor="qor-plan-type">Interview type</Label>
            <select
              id="qor-plan-type"
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              value={interviewType}
              disabled={busy}
              onChange={(event) => setInterviewType(event.target.value as typeof interviewType)}
            >
              {["general", "technical", "behavioral", "cultural", "competency", "programming"].map(
                (type) => (
                  <option key={type} value={type}>
                    {type.charAt(0).toUpperCase() + type.slice(1)}
                  </option>
                ),
              )}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="qor-plan-count">Number of questions (1–30)</Label>
            <Input
              id="qor-plan-count"
              type="number"
              min={1}
              max={30}
              step={1}
              required
              value={questionCount}
              onChange={(event) => setQuestionCount(event.target.value)}
              disabled={busy}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="qor-plan-language">Language code</Label>
            <Input
              id="qor-plan-language"
              value={language}
              onChange={(event) => setLanguage(event.target.value)}
              disabled={busy}
              required
              placeholder="Example: en-US"
              aria-describedby="qor-plan-language-help"
            />
            <p id="qor-plan-language-help" className="text-xs text-muted-foreground">
              Use a language supported by your native interview configuration, such as en-US.
            </p>
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={busy || !valid || !!create.data}
            data-testid="button-generate-qor-plan"
          >
            {busy
              ? "Generating and saving…"
              : create.data
                ? "Plan saved"
                : "Generate and save plan"}
          </Button>
          {busy && (
            <p role="status" className="text-xs text-muted-foreground">
              Please wait for generation to finish. Do not submit another request.
            </p>
          )}
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {create.data && (
        <div role="status" className="space-y-2" data-testid="qor-created-plan-preview">
          <p className="text-sm font-medium">Saved: {create.data.title}</p>
          <p className="text-xs text-muted-foreground">
            Review these questions, then use Review preparation below. No invitation was sent.
          </p>
          <ol className="max-h-72 list-decimal space-y-2 overflow-y-auto pl-5 text-sm">
            {create.data.questions.map((question) => (
              <li key={question.id}>{question.text}</li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
