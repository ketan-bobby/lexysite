import { googleStaffConfig } from "./google-staff-config";
import {
  deferUncheckableGoogleMeet,
  dueGoogleMeetChecks,
  googleMeetReconciliationStore,
} from "./google-meet-reconciliation-store";
import { googleMeetReconciliationProvider } from "./google-meet-reconciliation-provider";
import { reconcileGoogleMeet } from "./google-meet-reconciliation";
import { logger } from "./logger";

export function startGoogleMeetReconciliationScheduler() {
  let running = false;
  async function tick() {
    const config = googleStaffConfig();
    if (running || !config) return;
    running = true;
    try {
      const due = await dueGoogleMeetChecks(Date.now());
      // Four bounded readers; each performs at most token/account/original-event
      // requests. The candidate never waits for or initiates this work.
      for (let i = 0; i < due.length; i += 4) {
        await Promise.all(
          due.slice(i, i + 4).map(async (row) => {
            try {
              await reconcileGoogleMeet(
                googleMeetReconciliationStore(
                  { candidateId: row.candidateId, userId: row.userId! },
                  row.scheduleId,
                ),
                googleMeetReconciliationProvider(config),
                config.fingerprint,
              );
            } catch {
              logger.warn("Google Meet freshness check unavailable; Join remains fail-closed");
            } finally {
              // Only touches the original queued snapshot when no claim/read
              // could advance it. A completed/newer check makes this CAS a no-op.
              await deferUncheckableGoogleMeet(row.attempt).catch(() => {
                logger.warn("Google Meet freshness deferral unavailable; stale Join links expire");
              });
            }
          }),
        );
      }
    } catch {
      logger.warn("Google Meet freshness queue unavailable; stale Join links expire");
    } finally {
      running = false;
    }
  }
  const initial = setTimeout(() => void tick(), 10_000);
  const timer = setInterval(() => void tick(), 60_000);
  initial.unref();
  timer.unref();
}
