import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { authHeaders } from "@/lib/api";
import { downloadRecording } from "@/lib/recording-download";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@workspace/react-hooks/use-toast";

const BASE = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";
type Recording = { attemptId: string; partCount: number; startedAt: string; contiguous: boolean };

export type SavedRecordingsStatus = {
  count: number;
  loading: boolean;
  error: boolean;
};

export function InterviewSavedRecordings({
  interviewId,
  hasFinalRecording = false,
  onStatusChange,
}: {
  interviewId: string;
  hasFinalRecording?: boolean;
  onStatusChange?: (status: SavedRecordingsStatus) => void;
}) {
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [selected, setSelected] = useState("");
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    const controller = new AbortController();
    setRecordings([]);
    setSelected("");
    setError("");
    setListLoading(true);
    fetch(`${BASE}/api/interviews/${interviewId}/recording-segments`, {
      headers: authHeaders(),
      credentials: "include",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Saved recording segments are temporarily unavailable.");
        const data = await response.json();
        const nextRecordings: Recording[] = Array.isArray(data.recordings) ? data.recordings : [];
        setRecordings(nextRecordings);
        setSelected(nextRecordings[0]?.attemptId ?? "");
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false);
      });
    return () => controller.abort();
  }, [interviewId]);

  useEffect(() => {
    onStatusChange?.({
      count: recordings.length,
      loading: listLoading,
      error: Boolean(error),
    });
  }, [recordings.length, listLoading, error, onStatusChange]);

  /* When a single uninterrupted attempt already has a healthy final recording,
     suppress the duplicate single-segment player (and skip fetching its bytes).
     If the final recording fails or the interview had multiple resumed attempts,
     this component immediately renders as the primary/fallback player. */
  const suppressedByFinal = hasFinalRecording && recordings.length === 1 && !error;

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = "";
    setSource("");
    if (!selected || suppressedByFinal) return () => controller.abort();
    setLoading(true);
    setError("");
    fetch(`${BASE}/api/interviews/${interviewId}/recording-segments/${selected}`, {
      headers: authHeaders(),
      credentials: "include",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(
            response.status === 409
              ? "Some chunks are missing. Use the final session recording below if available."
              : "This recording could not be loaded.",
          );
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setSource(objectUrl);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [selected, interviewId, suppressedByFinal]);

  if (suppressedByFinal) return null;
  if (!recordings.length && !error) return null;

  const selectedIndex = recordings.findIndex((r) => r.attemptId === selected);
  const downloadLabelId =
    recordings.length > 1 && selectedIndex >= 0
      ? `${interviewId}-segment-${selectedIndex + 1}`
      : interviewId;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {recordings.length > 1 ? "Saved recording segments" : "Saved interview recording"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Recordings from before and after a resume are retained separately. Periodic checkpoints
          may not include the last few seconds before an abrupt close.
        </p>
        {recordings.length > 0 && (
          <label className="block text-sm">
            Recording
            <select
              className="ml-2 rounded border bg-background p-2"
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              {recordings.map((recording, index) => (
                <option key={recording.attemptId} value={recording.attemptId}>
                  Segment {index + 1} · {new Date(recording.startedAt).toLocaleString()}
                  {!recording.contiguous ? " · incomplete" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {loading && <p role="status">Loading saved recording…</p>}
        {error && (
          <p role="alert" className="text-sm text-amber-600">
            {error}
          </p>
        )}
        {source && (
          <>
            <video
              aria-label="Saved interview recording segment"
              controls
              src={source}
              className="w-full max-h-[540px] bg-black rounded"
            />
            <div className="flex items-center justify-end gap-3">
              <Button
                variant="outline"
                className="gap-2 text-sm"
                disabled={downloading}
                onClick={async () => {
                  if (!selected || downloading) return;
                  setDownloading(true);
                  try {
                    await downloadRecording(
                      `${BASE}/api/interviews/${interviewId}/recording-segments/${selected}`,
                      downloadLabelId,
                      authHeaders(),
                    );
                  } catch {
                    toast({
                      title: "Could not download recording",
                      description: "Please try again. If this continues, reload the page.",
                      variant: "destructive",
                    });
                  } finally {
                    setDownloading(false);
                  }
                }}
              >
                {downloading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                {downloading ? "Downloading…" : "Download Recording"}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
