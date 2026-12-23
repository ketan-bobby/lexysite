import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { resolveCandidateSession } from "../lib/portal-auth";
import { sendEmail, isEmailConfigured, plainToHtml } from "../lib/email";
import { rateLimit } from "../middlewares/rateLimit";
import {
  createEmailConfirmationToken,
  isMissingConfirmationTable,
  readEmailConfirmation,
  saveEmailConfirmation,
  verifyEmailConfirmationToken,
} from "../lib/candidate-email-confirmation";

const router = Router();
const path = "/portal/email-confirmation";
const limit = rateLimit({
  windowMs: 60 * 60_000,
  max: 10,
  keyFn: (req) => req.headers.authorization ?? req.ip ?? "unknown",
  scope: "portal-email-confirmation",
});
const body = z.object({ token: z.string().min(1).max(1000) }).strict();

async function account(req: Request, res: Response) {
  const session = await resolveCandidateSession(req);
  const state = session ? await readEmailConfirmation(session.userId) : null;
  if (!session || !state) {
    res.status(401).json({ error: "Candidate sign-in required." });
    return null;
  }
  return { ...state, userId: session.userId };
}

function fail(error: unknown, res: Response, next: NextFunction) {
  if (isMissingConfirmationTable(error)) {
    res.status(503).json({ error: "Email confirmation is not available yet." });
    return;
  }
  next(error);
}

router.get(path, async (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const me = await account(req, res);
    if (me) res.json({ confirmed: me.confirmed, email: me.email });
  } catch (error) {
    fail(error, res, next);
  }
});

router.post(path, limit, async (req, res, next) => {
  try {
    const me = await account(req, res);
    if (!me) return;
    if (!isEmailConfigured()) {
      res.status(503).json({ error: "Email is not available right now." });
      return;
    }
    const baseUrl = (process.env.APP_BASE_URL || "https://app.l3xy.ai").replace(/\/$/, "");
    const url = `${baseUrl}/portal/interviews#confirm=${createEmailConfirmationToken(me.userId, me.email)}`;
    const text = `Confirm your email to see all your interviews in Lexy.\n\nOpen this link while signed in to your account. It works for one hour:\n${url}\n\nIf you did not ask for this, ignore this email.`;
    const sent = await sendEmail({
      to: me.email,
      subject: "Confirm your email to see your interviews",
      text,
      html: plainToHtml(text),
    });
    if (!sent.ok) {
      res.status(503).json({ error: "The email could not be sent. Try again later." });
      return;
    }
    res.json({ sent: true });
  } catch (error) {
    fail(error, res, next);
  }
});

router.post(`${path}/confirm`, limit, async (req, res, next) => {
  try {
    const me = await account(req, res);
    if (!me) return;
    const parsed = body.safeParse(req.body);
    if (!parsed.success || !verifyEmailConfirmationToken(parsed.data.token, me.userId, me.email)) {
      res.status(400).json({
        error:
          "This confirmation link has expired or belongs to another account. Request a new one.",
      });
      return;
    }
    await saveEmailConfirmation(me.userId, me.email);
    res.json({ confirmed: true });
  } catch (error) {
    fail(error, res, next);
  }
});

export default router;
