import { Router } from "express";
import { GetCandidateGoogleMeetParams, GetCandidateGoogleMeetResponse } from "@workspace/api-zod";
import { resolveCandidateSession } from "../lib/portal-auth";
import { candidateGoogleMeet } from "../lib/candidate-google-meet-store";

export function candidateGoogleMeetRouter(
  deps = {
    session: resolveCandidateSession,
    read: candidateGoogleMeet,
  },
) {
  const router = Router();
  router.get("/portal/interview-schedules/:scheduleId/google-meet", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const self = await deps.session(req);
      if (!self) return res.status(401).json({ error: "Candidate sign-in required." });
      const { scheduleId } = GetCandidateGoogleMeetParams.parse(req.params);
      const view = await deps.read(self, scheduleId);
      if (!view) return res.status(404).json({ error: "Appointment not found." });
      return res.json(GetCandidateGoogleMeetResponse.parse(view));
    } catch {
      return res.status(503).json({ error: "Meeting details unavailable. Please try again." });
    }
  });
  return router;
}
export default candidateGoogleMeetRouter();
