import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildInterviewIcs,
  formatInterviewWhen,
  formatScheduleEmailContent,
  isIndiaRole,
} from "./candidate-schedule-email";

describe("formatScheduleEmailContent", () => {
  it("builds a candidate confirmation email with a direct booking link when provided", () => {
    const out = formatScheduleEmailContent({
      candidateName: "Priya Sharma",
      companyName: "LINX INC",
      jobTitle: "Senior Data Engineer",
      interviewTypeLabel: "Hiring Manager Interview",
      scheduledAt: new Date("2026-12-28T15:00:00Z"),
      durationMinutes: 45,
      location: "Zoom",
      confirmUrl: "https://app.l3xy.ai/book-interview#token=abc123",
      hasDirectBookingLink: true,
    });

    assert.equal(out.subject, "Interview scheduled: Senior Data Engineer at LINX INC");
    assert.match(out.text, /Hi Priya,/);
    assert.match(out.text, /45 minutes/);
    assert.match(out.text, /Location \/ Link: Zoom/);
    assert.match(out.text, /https:\/\/app\.l3xy\.ai\/book-interview#token=abc123/);
    assert.match(out.html, /Confirm or Request Another Time/);
  });

  it("falls back to candidate portal confirmation copy when no direct booking link is passed", () => {
    const out = formatScheduleEmailContent({
      candidateName: "Alex Kim",
      companyName: "Acme Corp",
      jobTitle: "QA Engineer",
      interviewTypeLabel: "Technical Interview",
      scheduledAt: new Date("2026-12-29T18:30:00Z"),
      durationMinutes: 60,
      confirmUrl: "https://app.l3xy.ai/portal/interviews",
      hasDirectBookingLink: false,
    });

    assert.match(out.text, /sign in to your candidate portal/);
    assert.match(out.html, /Review &amp; Confirm Interview/);
    assert.doesNotMatch(out.text, /Location \/ Link:/);
  });
});

describe("buildInterviewIcs", () => {
  it("generates a valid RFC 5545 VCALENDAR invite without leaking attendee email addresses", () => {
    const ics = buildInterviewIcs({
      uid: "candidate-sched-1",
      summary: "Hiring Manager Interview: Senior Data Engineer (LINX INC)",
      description: "Confirm your interview time: https://app.l3xy.ai/portal/interviews",
      location: "Zoom",
      start: new Date("2026-12-28T15:00:00Z"),
      durationMinutes: 45,
    });

    assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
    assert.match(ics, /METHOD:PUBLISH\r\n/);
    assert.match(ics, /DTSTART:20261228T150000Z\r\n/);
    assert.match(ics, /DTEND:20261228T154500Z\r\n/);
    assert.match(ics, /LOCATION:Zoom\r\n/);
    assert.doesNotMatch(ics, /ATTENDEE/);
    assert.match(ics, /STATUS:TENTATIVE\r\n/);
    assert.match(ics, /TRANSP:TRANSPARENT\r\n/);
    assert.match(ics, /END:VCALENDAR\r\n$/);
  });
});

describe("interview time display", () => {
  it("leads with India time for India-based roles only", () => {
    const at = new Date("2026-12-28T10:30:00Z");
    assert.match(formatInterviewWhen(at, true), /4:00 PM IST \(.*10:30 AM UTC\)/);
    assert.doesNotMatch(formatInterviewWhen(at, false), /IST/);
    assert.equal(isIndiaRole("Hyderabad, Telangana"), true);
    assert.equal(isIndiaRole("Indianapolis, IN, USA", "IN"), false);
    assert.equal(isIndiaRole(null, "IN"), true);
  });
});
