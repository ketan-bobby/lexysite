import { z } from "zod/v4";
import { googleInterviewEvents } from "./google-interview-event";
import { googleStaffProvider } from "./google-staff-provider";
import { openGoogleCredential, sealGoogleCredential } from "./google-staff-service";
import { googleStaffStore } from "./google-staff-store";
import type { GoogleStaffConfig } from "./google-staff-config";
import type { MeetReconciliationProvider } from "./google-meet-reconciliation";

/** Dedicated organizer OAuth, never the project connector. Only account and
 * known-original-event reads, with per-request deadlines and no retries. */
export function googleMeetReconciliationProvider(
  config: GoogleStaffConfig,
  request: typeof fetch = fetch,
): MeetReconciliationProvider {
  return {
    async read(r, details) {
      const c = r.connection!,
        actor = { id: c.userId, tenantId: c.tenantId };
      const token = await googleStaffProvider(config, request).refresh(
        openGoogleCredential(actor, "refresh", c.refreshTokenEnc!),
        true,
      );
      // Credential rotation is durable before any subsequent read can fail.
      if (
        token.refreshToken &&
        !(await googleStaffStore().rotate(
          actor,
          c.revision,
          c.refreshTokenEnc!,
          sealGoogleCredential(actor, "refresh", token.refreshToken),
        ))
      )
        throw new Error("grant_changed");
      const response = await request("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${token.accessToken}` },
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      });
      if (!response.ok) throw new Error("account_unavailable");
      const account = z
        .object({ sub: z.string().min(1), email: z.email(), email_verified: z.literal(true) })
        .parse(await response.json());
      // Verify the actual current token identity before reading even a known ID.
      if (
        account.sub !== c.subject ||
        account.email.trim().toLowerCase() !== c.accountEmail!.trim().toLowerCase()
      )
        throw new Error("account_changed");
      return {
        subject: account.sub,
        email: account.email,
        receipt: await googleInterviewEvents(request).read(token.accessToken, details),
      };
    },
  };
}
