/**
 * A portal sign-in is linked to ONE candidate record, but the same person can
 * have records under several companies. Those are shown only after the account
 * proves it controls its email: self-registration does not prove that, so a
 * bare email match would expose another person's interviews.
 *
 * Proof = opening an emailed link while signed in as that same account.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import {
  dbAdmin,
  applicationsTable,
  candidatesTable,
  interviewSchedulesTable,
  usersTable,
  candidateEmailConfirmationsTable as confirmations,
} from "@workspace/db";
import { resolveCandidateSession } from "./portal-auth";

const TTL_MS = 60 * 60_000;

export const emailHash = (email: string) =>
  createHash("sha256").update(email.trim().toLowerCase()).digest("hex");

function sign(payload: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET is required");
  return createHmac("sha256", secret).update(`portal-email-confirm:${payload}`).digest("base64url");
}

export function createEmailConfirmationToken(userId: string, email: string, now = Date.now()) {
  const payload = Buffer.from(
    JSON.stringify({ u: userId, e: emailHash(email), x: now + TTL_MS }),
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** True only for an unexpired, untampered token for this account AND address. */
export function verifyEmailConfirmationToken(
  token: string,
  userId: string,
  email: string,
  now = Date.now(),
): boolean {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return false;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
  try {
    const claim = JSON.parse(Buffer.from(payload, "base64url").toString());
    return claim.u === userId && claim.e === emailHash(email) && claim.x > now;
  } catch {
    return false;
  }
}

/** The migration may not have run yet; that must not break the portal. */
export function isMissingConfirmationTable(error: unknown): boolean {
  let cause = error;
  for (let i = 0; i < 6 && cause && typeof cause === "object"; i++) {
    const value = cause as { code?: string; cause?: unknown };
    if (value.code === "42P01") return true;
    cause = value.cause;
  }
  return false;
}

export async function readEmailConfirmation(userId: string) {
  const [user] = await dbAdmin
    .select({ email: usersTable.email })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (!user) return null;
  const [row] = await dbAdmin
    .select({ emailHash: confirmations.emailHash })
    .from(confirmations)
    .where(eq(confirmations.userId, userId));
  return { email: user.email, confirmed: row?.emailHash === emailHash(user.email) };
}

export async function saveEmailConfirmation(userId: string, email: string) {
  const values = { userId, emailHash: emailHash(email), confirmedAt: new Date() };
  await dbAdmin
    .insert(confirmations)
    .values(values)
    .onConflictDoUpdate({ target: confirmations.userId, set: values });
}

/** Other candidate records with the confirmed address; [] until confirmed. */
export async function confirmedOtherCandidateIds(
  userId: string,
  linkedCandidateId: string,
): Promise<string[]> {
  try {
    const state = await readEmailConfirmation(userId);
    if (!state?.confirmed) return [];
    const rows = await dbAdmin
      .select({ id: candidatesTable.id })
      .from(candidatesTable)
      .where(
        and(
          sql`lower(${candidatesTable.email}) = ${state.email.trim().toLowerCase()}`,
          ne(candidatesTable.id, linkedCandidateId),
          or(isNull(candidatesTable.userId), eq(candidatesTable.userId, userId)),
          isNull(candidatesTable.dataErasedAt),
        ),
      );
    return rows.map((r) => r.id);
  } catch (error) {
    if (isMissingConfirmationTable(error)) return [];
    throw error;
  }
}

/**
 * Which of the account's records owns this schedule. Falls back to the linked
 * record, so the route's own ownership predicate still rejects everything else.
 */
export async function resolveScheduleCandidateId(req: {
  headers: { authorization?: string | string[] };
  params: { scheduleId?: string | string[] };
}): Promise<string | null> {
  const session = await resolveCandidateSession(req);
  if (!session) return null;
  const [row] = await dbAdmin
    .select({ candidateId: applicationsTable.candidateId })
    .from(interviewSchedulesTable)
    .innerJoin(applicationsTable, eq(applicationsTable.id, interviewSchedulesTable.applicationId))
    .where(eq(interviewSchedulesTable.id, String(req.params.scheduleId)))
    .limit(1);
  if (!row || row.candidateId === session.candidateId) return session.candidateId;
  const others = await confirmedOtherCandidateIds(session.userId, session.candidateId);
  return others.includes(row.candidateId) ? row.candidateId : session.candidateId;
}
