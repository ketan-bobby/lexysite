/** Synthetic regression entry only; never imported by the application router. */
import { createRoot } from "react-dom/client";
import { OfferedTimesDialog } from "../components/scheduling/OfferedTimesDialog";
import "../index.css";

export function mountOfferedTimesFixture(host: HTMLElement) {
  if (!import.meta.env.DEV) throw new Error("development-only fixture");
  createRoot(host).render(
    <OfferedTimesDialog scheduleId="synthetic-dst" onClose={() => {}} onPublished={() => {}} />,
  );
}
