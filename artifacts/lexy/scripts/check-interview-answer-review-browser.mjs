// Exercises the REAL InterviewRoom with synthetic API/media only.
// Run against the running preview: node scripts/check-interview-answer-review-browser.mjs
// CHROME_PATH selects system Chromium; LEXY_BASE_URL defaults to http://localhost.
import { mkdirSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer";

const BASE = (process.env.LEXY_BASE_URL || "http://localhost").replace(/\/$/, "");
const SHOTS =
  process.env.SCREENSHOT_DIR ||
  path.resolve(import.meta.dirname, "../../../generated-artifacts/interview-answer-review");
mkdirSync(SHOTS, { recursive: true });
const SID = "synth-review-regression";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Node-side synthetic session + capture state (never a real interview record).
const cfg = { consentRequired: true, sttSeg: "", sttFull: "", converseCount: 0 };
const cap = { saveTurn: [], converse: [], transcribe: [], consent: [], begin: [], other: [] };
const S = { answers: [], currentQuestionIndex: 0, status: "invited", startedAt: null };

const FAKE_MEDIA = () => {
  window.__lvl = 0;
  const mkStream = () => {
    const s = new MediaStream();
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 240;
    s.addTrack(c.captureStream(5).getVideoTracks()[0]);
    const d = new AudioContext().createMediaStreamDestination();
    s.addTrack(d.stream.getAudioTracks()[0]);
    return s;
  };
  navigator.mediaDevices.getUserMedia = async () => mkStream();
  navigator.mediaDevices.getDisplayMedia = undefined;
  // Full-answer capture uses start(timeslice); previews use start().
  window.MediaRecorder = class {
    constructor(stream, opts) {
      this.stream = stream;
      this.state = "inactive";
      this.mimeType = (opts && opts.mimeType) || "audio/webm";
      this.ts = 0;
    }
    start(ts) {
      this.state = "recording";
      this.ts = ts || 0;
      if (ts === 1000) window.__answerRecorder = this;
      if (this.ts)
        this._iv = setInterval(
          () =>
            this.ondataavailable &&
            this.ondataavailable({
              data: new Blob([new TextEncoder().encode("FULL" + "x".repeat(996))], {
                type: this.mimeType,
              }),
            }),
          this.ts,
        );
    }
    stop() {
      if (this.state === "inactive") return;
      this.state = "inactive";
      clearInterval(this._iv);
      const tag = this.ts ? "FULL" : "SEG";
      setTimeout(() => {
        // Flush the final data even if Send precedes the first timeslice.
        this.ondataavailable &&
          this.ondataavailable({
            data: new Blob([new TextEncoder().encode(tag + "y".repeat(1200))], {
              type: this.mimeType,
            }),
          });
        this.onstop && this.onstop();
      }, 20);
    }
    static isTypeSupported() {
      return true;
    }
    addEventListener() {}
    removeEventListener() {}
  };
  AnalyserNode.prototype.getByteFrequencyData = function (arr) {
    const v = window.__lvl || 0;
    for (let i = 0; i < arr.length; i++) arr[i] = v;
  };
};

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function handleApi(req, url) {
  const m = req.method();
  const p = url.pathname.replace(/^.*\/api/, "");
  const base = `/interviews/${SID}`;
  if (p === `${base}/consent-status`) {
    cap.consent.push("status");
    return json({
      required: cfg.consentRequired,
      disclosure: {
        version: "v-synth",
        ai: { text: "Synthetic AI disclosure" },
        biometric: { text: "Synthetic biometric disclosure" },
      },
    });
  }
  if (p === `${base}/consent` && m === "POST") {
    cap.consent.push("post");
    cfg.consentRequired = false;
    return json({ ok: true });
  }
  if (p === `${base}/begin` && m === "POST") {
    cap.begin.push("begin");
    return json({
      ...S,
      expiresAt: new Date(Date.now() + 3600e3).toISOString(),
      durationHours: 1,
      resumed: S.answers.length > 0,
    });
  }
  if (p === base) return json(S);
  if (p === `${base}/intro`) return json({ mode: "fallback" });
  if (p === `${base}/configuration`)
    return json({
      id: "plan-synth",
      language: "en-US",
      interviewType: "general",
      questions: [],
      totalQuestions: 8,
    });
  if (p === `${base}/transcribe` && m === "POST") {
    const head = (req.postData() || "").slice(0, 4);
    const t = head === "FULL" ? cfg.sttFull : cfg.sttSeg;
    cap.transcribe.push({ kind: head, text: t });
    return json({ transcript: t });
  }
  if (p === `${base}/converse` && m === "POST") {
    const body = JSON.parse(req.postData() || "{}");
    cfg.converseCount += 1;
    cap.converse.push({ history: body.history || [], questionNumber: body.questionNumber });
    return json({ text: `Synthetic question ${S.answers.length + 1}?`, isClosing: false });
  }
  if (p === `${base}/save-turn` && m === "POST") {
    const body = JSON.parse(req.postData() || "{}");
    cap.saveTurn.push(body);
    S.answers.push({
      questionText: body.questionText,
      answer: body.answerText,
      turnNumber: body.turnNumber,
    });
    S.currentQuestionIndex = S.answers.length;
    return json({ ok: true });
  }
  if (p === `${base}/capture-diagnostics`) return json({ ok: true });
  if (p === `${base}/end` && m === "POST") {
    cap.other.push("end");
    return json({ status: "processing" });
  }
  return json({ error: "synthetic: unmocked" }, 404);
}

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || undefined,
  args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"],
});
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

async function newPage(viewport) {
  const page = await browser.newPage();
  page.on("dialog", (dialog) => dialog.accept());
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(FAKE_MEDIA);
  await page.setRequestInterception(true);
  page.on("request", async (req) => {
    const url = new URL(req.url());
    if (url.origin !== BASE)
      return req.url().startsWith("data:") || req.url().startsWith("blob:")
        ? req.continue()
        : req.abort();
    if (
      url.pathname.includes("/api/interviews/tts") ||
      url.pathname.includes("/api/storage") ||
      url.pathname.includes("/api/objects")
    )
      return req.respond(json({ error: "synthetic off" }, 500));
    if (url.pathname.includes(`/api/interviews/${SID}`)) {
      const r = await handleApi(req, url);
      return req.respond(r);
    }
    if (url.pathname.includes("/api/"))
      return req.respond(json({ error: "unmocked API blocked" }, 503));
    return req.continue();
  });
  return page;
}

const btnClick = (page, text) =>
  page.evaluate((t) => {
    const b = [...document.querySelectorAll("button")].find(
      (x) => !x.disabled && (x.innerText.trim() === t || x.getAttribute("aria-label") === t),
    );
    if (!b) return false;
    b.click();
    return true;
  }, text);
const reviewOpen = (page) =>
  page.evaluate(() => !!document.querySelector('section[aria-label="Review captured answer"]'));
const reviewText = (page) =>
  page.evaluate(
    () =>
      document.querySelector('textarea[aria-label="Captured answer to confirm"]')?.value ?? null,
  );
const setReviewText = async (page, text) =>
  page.evaluate((t) => {
    const el = document.querySelector('textarea[aria-label="Captured answer to confirm"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, t);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, text);
async function until(fn, ms = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return true;
    await wait(300);
  }
  return false;
}
async function readyToSpeak(page) {
  if (
    !(await until(() => page.evaluate(() => window.__answerRecorder?.state === "recording"), 20000))
  ) {
    throw new Error("The next answer recorder did not start");
  }
}
async function speak(page, ms) {
  await readyToSpeak(page);
  await page.evaluate(() => {
    window.__lvl = 60;
  });
  await wait(ms);
  await page.evaluate(() => {
    window.__lvl = 0;
  });
}

try {
  const page = await newPage({ width: 1280, height: 800 });
  await page.goto(`${BASE}/interviews/${SID}/room`, { waitUntil: "domcontentloaded" });
  // Consent gate: both separate boxes, then continue.
  await until(
    () => page.evaluate(() => !!document.querySelector('[role="checkbox"],input[type="checkbox"]')),
    15000,
  );
  await page.evaluate(() => {
    [...document.querySelectorAll('[role="checkbox"],input[type="checkbox"]')]
      .slice(0, 2)
      .forEach((el) => el.click());
  });
  await wait(300);
  await btnClick(page, "I consent — continue");
  await until(() => btnClick(page, "Start Interview with Lexy"), 15000);
  await until(() => page.evaluate(() => document.body.innerText.includes("Speak now")), 15000);
  check(
    "consent gate posts consent and starts the interview",
    cap.consent.includes("post") && cap.converse.length >= 1,
  );

  // 1. Normal sustained answer auto-submits (no review), saves FULL text.
  cfg.sttSeg = "I built the billing service in Go";
  cfg.sttFull = "I built the billing service in Go and owned the on-call rotation.";
  let n = cap.saveTurn.length;
  await speak(page, 3500);
  await until(() => cap.saveTurn.length > n, 25000);
  await wait(800);
  check(
    "sustained answer auto-submits with the full-answer text, not the segment preview",
    cap.saveTurn.length === n + 1 && cap.saveTurn[n].answerText === cfg.sttFull,
    JSON.stringify(cap.saveTurn[n]),
  );
  check("sustained answer: no review panel", !(await reviewOpen(page)));

  // 2. Isolated spike with non-empty transcript stays unsubmitted until confirmation.
  cfg.sttSeg = "Kubernetes";
  cfg.sttFull = "Kubernetes cluster";
  n = cap.saveTurn.length;
  let c = cap.converse.length;
  await speak(page, 120);
  const opened = await until(() => reviewOpen(page), 25000);
  check(
    "isolated spike opens review panel with transcript prefilled",
    opened && (await reviewText(page)) === "Kubernetes cluster",
  );
  await wait(11000);
  check(
    "delayed silence while review is open does not save or advance",
    cap.saveTurn.length === n && cap.converse.length === c && (await reviewOpen(page)),
  );

  // 3. Edit to explicit skill-gap, then confirm saves the exact edited text.
  const skillGap =
    "I have not used Kubernetes in production; my experience is Docker Compose only.";
  await setReviewText(page, skillGap);
  n = cap.saveTurn.length;
  await btnClick(page, "Confirm this answer");
  await until(() => cap.saveTurn.length > n, 10000);
  await wait(800);
  check(
    "confirm saves the exact edited skill-gap text",
    cap.saveTurn.length === n + 1 && cap.saveTurn[n].answerText === skillGap,
    JSON.stringify(cap.saveTurn[n]),
  );

  // 4. Record again discards an uncertain take without consuming a question.
  cfg.sttSeg = "Docker Swarm";
  cfg.sttFull = "Docker Swarm wrong take";
  n = cap.saveTurn.length;
  c = cap.converse.length;
  await speak(page, 120);
  await until(() => reviewOpen(page), 25000);
  await btnClick(page, "Record again");
  await wait(1500);
  check(
    "Record again closes review without save or converse",
    !(await reviewOpen(page)) && cap.saveTurn.length === n && cap.converse.length === c,
  );
  cfg.sttSeg = "Docker Compose for local development";
  cfg.sttFull = "Docker Compose for local development and CI pipelines.";
  await speak(page, 3500);
  await until(() => cap.saveTurn.length > n, 25000);
  await wait(800);
  check(
    "after Record again the same question is answered (turn saved with Q text, wrong take absent)",
    cap.saveTurn.length === n + 1 &&
      !JSON.stringify(cap.saveTurn).includes("Docker Swarm") &&
      cap.saveTurn[n].answerText.startsWith("Docker Compose"),
    JSON.stringify(cap.saveTurn[n]),
  );

  // 5. Manual quiet short non-English answer is reviewable then confirmable.
  cfg.sttSeg = "";
  cfg.sttFull = "Sí, trabajo con Python desde hace dos años.";
  n = cap.saveTurn.length;
  c = cap.converse.length;
  await readyToSpeak(page);
  await btnClick(page, "Send answer now");
  await until(() => reviewOpen(page), 15000);
  check(
    "manual quiet Spanish answer opens review with exact text and no save",
    (await reviewOpen(page)) &&
      (await reviewText(page)) === cfg.sttFull &&
      cap.saveTurn.length === n &&
      cap.converse.length === c,
  );
  await btnClick(page, "Confirm this answer");
  await until(() => cap.saveTurn.length > n, 10000);
  await wait(800);
  check("confirmed Spanish answer saved exactly", cap.saveTurn[n]?.answerText === cfg.sttFull);

  // 6. Silence / empty transcription does not save or advance.
  cfg.sttSeg = "";
  cfg.sttFull = "";
  n = cap.saveTurn.length;
  c = cap.converse.length;
  await readyToSpeak(page);
  await btnClick(page, "Send answer now");
  await wait(3000);
  await btnClick(page, "Send answer now");
  await wait(3000);
  check(
    "empty transcription twice: no save, no converse, no review",
    cap.saveTurn.length === n && cap.converse.length === c && !(await reviewOpen(page)),
  );

  // 7. Pending answer, then resume: saved answers kept, pending excluded.
  cfg.sttSeg = "PENDING-ZETA-UNCONFIRMED";
  cfg.sttFull = "PENDING-ZETA-UNCONFIRMED Terraform modules";
  await btnClick(page, "Switch to microphone");
  await wait(1200);
  await speak(page, 120);
  await until(() => reviewOpen(page), 25000);
  const savedBeforeReload = S.answers.length;
  await page.reload({ waitUntil: "domcontentloaded" });
  await until(
    () => page.evaluate(() => document.body.innerText.includes("Continue interview")),
    15000,
  );
  check(
    "resume view reflects saved answers only",
    savedBeforeReload === S.answers.length &&
      (await page.evaluate(() => document.body.innerText.includes("4 of 8 answers saved"))) &&
      !(await page.evaluate(() => document.body.innerText.includes("PENDING-ZETA"))),
  );
  c = cap.converse.length;
  await btnClick(page, "Continue interview");
  await until(() => cap.converse.length > c, 15000);
  await wait(500);
  const resumeHistory = JSON.stringify(cap.converse[cap.converse.length - 1]?.history ?? []);
  check(
    "resume converse history contains saved answers and excludes the unconfirmed pending answer",
    resumeHistory.includes("Sí, trabajo con Python") &&
      !resumeHistory.includes("PENDING-ZETA") &&
      !JSON.stringify(cap.saveTurn).includes("PENDING-ZETA") &&
      !JSON.stringify(cap.converse).includes("PENDING-ZETA"),
  );

  // 8. Desktop + narrow-screen screenshots of the real review panel.
  cfg.sttSeg = "MOBILE-REVIEW-CHECK";
  cfg.sttFull = "MOBILE-REVIEW-CHECK short answer";
  await speak(page, 120);
  const desk = await until(() => reviewOpen(page), 25000);
  if (desk) {
    const el = await page.$('section[aria-label="Review captured answer"]');
    await el.screenshot({ path: path.join(SHOTS, "review-desktop.png") });
  }
  check("desktop review panel screenshot captured", desk);
  // Resize only: changing isMobile reloads Chromium and discards pending review.
  await page.setViewport({ width: 390, height: 844 });
  await wait(800);
  const mob = await reviewOpen(page);
  if (mob) {
    const el = await page.$('section[aria-label="Review captured answer"]');
    await el.screenshot({ path: path.join(SHOTS, "review-mobile.png") });
  }
  check("mobile review panel screenshot captured", mob);
  await page.close();
} catch (err) {
  console.error("ERROR", err);
  results.push({ name: "run", ok: false });
} finally {
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${SHOTS}`,
  );
  process.exitCode = failed.length ? 1 : 0;
}
