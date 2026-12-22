/**
 * MeetingLiveCapture — records a human meeting locally in the browser (shared
 * tab/display video and audio + microphone). On Stop the file is handed to the parent,
 * which uploads and processes it.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { AlertTriangle, Check, Loader2, Mic, Square, Trash2 } from "lucide-react";
import { createMeetingCaptureSession } from "@/lib/meeting-live-capture";
import { MEETING_RECORDING_LIMIT_LABEL } from "@/lib/meeting-recording-limits";

type Phase = "idle" | "requesting" | "recording" | "stopping" | "ready";
export const CONSENT_SCRIPT =
  "My name is [your name]. I agree to this meeting being recorded on video and audio, and to the recording being transcribed and summarised by AI for this hiring process.";

function fmt(s: number) {
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function MeetingLiveCapture({
  onRecorded,
  disabled,
  onBusyChange,
}: {
  /** consentStatement is null when nobody confirmed that everyone agreed. */
  onRecorded: (file: File, consentStatement: string | null) => void;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [agreed, setAgreed] = useState(false);
  const [preview, setPreview] = useState<{ stream: MediaStream; hasCamera: boolean } | null>(null);
  const statementRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);

  const sessionRef = useRef<ReturnType<typeof createMeetingCaptureSession> | null>(null);
  const tokenRef = useRef(0); // invalidates callbacks of stale sessions
  const busyRef = useRef(onBusyChange);
  busyRef.current = onBusyChange;

  const busy = phase === "requesting" || phase === "recording" || phase === "stopping";
  useEffect(() => {
    busyRef.current?.(busy);
  }, [busy]);

  // Unmount: invalidate callbacks, discard session, release busy.
  useEffect(
    () => () => {
      tokenRef.current++;
      sessionRef.current?.discard();
      sessionRef.current = null;
      busyRef.current?.(false);
    },
    [],
  );

  // Elapsed counter while recording.
  useEffect(() => {
    if (phase !== "recording") return;
    const startedAt = Date.now();
    setElapsed(0);
    const t = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - startedAt) / 1000)),
      500,
    );
    return () => window.clearInterval(t);
  }, [phase]);

  // Warn about losing unsaved local audio.
  useEffect(() => {
    if (phase === "idle") return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [phase]);

  const start = async () => {
    if (sessionRef.current || disabled) return;
    setError(null);
    setAgreed(false);
    statementRef.current = null;
    const token = ++tokenRef.current;
    const live = () => tokenRef.current === token;
    setPreview(null);
    const s = createMeetingCaptureSession({
      onPreview: (stream, hasCamera) => live() && setPreview({ stream, hasCamera }),
      onState: (st) => live() && setPhase(st),
      onComplete: (file) => {
        if (!live()) return;
        sessionRef.current = null;
        setElapsed(0);
        setPhase("idle");
        if (!statementRef.current)
          setError(
            "Not uploaded, because consent wasn't confirmed. If everyone agreed, complete the consent section below and press Upload recording. Otherwise reload the page to delete it.",
          );
        onRecorded(file, statementRef.current);
      },
      onError: (msg) => {
        if (!live()) return;
        sessionRef.current?.discard();
        sessionRef.current = null;
        setError(msg || "Recording failed.");
        setPhase("idle");
      },
    });
    sessionRef.current = s;
    setPhase("requesting");
    try {
      await s.start();
    } catch (e) {
      if (!live()) return;
      s.discard();
      sessionRef.current = null;
      setError((e as Error)?.message || "Could not start recording.");
      setPhase("idle");
    }
  };

  const discard = () => {
    tokenRef.current++;
    sessionRef.current?.discard();
    sessionRef.current = null;
    setElapsed(0);
    setPhase("idle");
  };

  const confirmAgreed = () => {
    statementRef.current = `Consent script read aloud on the recording. Recorder confirmed on ${new Date().toLocaleString()} that every participant agreed.`;
    setAgreed(true);
  };

  const script = (
    <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
      <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">
        Ask each person to read this aloud
      </p>
      <p className="mt-1 text-base leading-relaxed" data-testid="text-consent-script">
        “{CONSENT_SCRIPT}”
      </p>
    </div>
  );

  return (
    <div
      className="space-y-3 rounded-xl border border-border/60 bg-muted/20 p-4"
      data-testid="panel-meeting-live-capture"
    >
      <div className="flex items-center gap-2">
        <Mic className="h-4 w-4 text-primary" />
        <h4 className="text-sm font-semibold">Record in browser</h4>
        <span className="ml-auto text-[11px] text-muted-foreground">
          max {MEETING_RECORDING_LIMIT_LABEL}
        </span>
      </div>
      <p role="note" className="text-xs text-amber-700 dark:text-amber-400">
        Local browser capture: audio-sharing support varies by browser and device. If sharing audio
        is unavailable, import an existing recording instead.
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Start, allow your camera and microphone, then pick the meeting tab or screen and turn on{" "}
        <strong>“Share tab audio”</strong> (or system audio). The video shows what you share, with
        your camera in the corner. Lexy does not join the call and does not identify speakers. First
        have everyone read the script below and press Everyone agreed. When you press Stop, Lexy
        uploads and transcribes the recording automatically, using the Spoken language selected
        below.
      </p>

      {phase === "idle" && (
        <div className="space-y-3">
          {script}
          <Button
            type="button"
            size="sm"
            className="gap-1.5"
            disabled={disabled}
            onClick={start}
            data-testid="button-capture-start"
          >
            <Mic className="h-3.5 w-3.5" />
            {error ? "Try again" : "Start recording"}
          </Button>
        </div>
      )}

      {phase === "recording" && preview && (
        <div className="space-y-1">
          <video
            ref={(el) => {
              if (el && el.srcObject !== preview.stream) el.srcObject = preview.stream;
            }}
            autoPlay
            muted
            playsInline
            className="aspect-video w-full max-w-md rounded-lg bg-black"
            aria-label="Live picture of the video being recorded"
            data-testid="video-capture-preview"
          />
          {!preview.hasCamera && (
            <p role="alert" className="text-xs text-red-600">
              Your camera is off, so only the shared screen is being recorded. To include yourself,
              press Discard, allow the camera and close other apps using it, then start again.
            </p>
          )}
        </div>
      )}

      {phase === "recording" && (
        <div className="space-y-2">
          {script}
          {agreed ? (
            <p className="flex items-center gap-1.5 text-sm" data-testid="status-capture-consent">
              <Check className="h-4 w-4 text-emerald-600" /> Consent confirmed. Carry on with the
              meeting.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                onClick={confirmAgreed}
                data-testid="button-capture-agreed"
              >
                <Check className="h-3.5 w-3.5" /> Everyone agreed
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={discard}
                data-testid="button-capture-declined"
              >
                Someone said no: delete
              </Button>
            </div>
          )}
        </div>
      )}

      {(phase === "requesting" || phase === "recording" || phase === "stopping") && (
        <div className="flex flex-wrap items-center gap-3" aria-live="polite">
          <span
            className="flex items-center gap-2 text-sm font-medium"
            data-testid="status-capture"
          >
            {phase === "recording" ? (
              <span className="h-2.5 w-2.5 rounded-full bg-red-500 motion-safe:animate-pulse" />
            ) : (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            )}
            {phase === "requesting"
              ? "Waiting for permissions…"
              : phase === "stopping"
                ? "Finalizing…"
                : "Recording"}
          </span>
          {phase === "recording" && (
            <span className="font-mono text-sm tabular-nums" data-testid="text-capture-elapsed">
              {fmt(elapsed)} / 60:00
            </span>
          )}
          <div className="ml-auto flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="gap-1.5"
              disabled={phase !== "recording" || !agreed}
              onClick={() => sessionRef.current?.stop()}
              data-testid="button-capture-stop"
            >
              <Square className="h-3.5 w-3.5" /> Stop and process
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="gap-1.5"
              onClick={discard}
              data-testid="button-capture-discard"
            >
              <Trash2 className="h-3.5 w-3.5" /> Discard
            </Button>
          </div>
        </div>
      )}

      {phase !== "idle" && (
        <p className="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          Stored only in this browser until you upload it. Closing or leaving this page loses it.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-600" data-testid="text-capture-error">
          {error}
        </p>
      )}
    </div>
  );
}

export default MeetingLiveCapture;
