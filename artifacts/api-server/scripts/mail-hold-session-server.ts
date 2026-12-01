/** Owned real-app HTTP process; no bootstrap, schedulers or provider credentials. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { registerChildHarnessPort } from "../../../scripts/test-egress-guard.mjs";

export async function startMailHoldSessionServer(signal: AbortSignal) {
  signal.throwIfAborted();
  const child = fork(fileURLToPath(new URL("./session-replica-worker.ts", import.meta.url)), [], {
    execArgv: [
      "--import",
      "tsx",
      "--experimental-test-module-mocks",
      "--import",
      fileURLToPath(new URL("../../../scripts/test-egress-guard.mjs", import.meta.url)),
    ],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DATABASE_URL: process.env.DATABASE_URL,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      // Initialization-only values, not real provider or application credentials.
      OPENAI_API_KEY: "inert-mail-hold-fixture",
      SESSION_SECRET: randomBytes(32).toString("hex"),
    },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let stderr = "";
  let simulatedEmails = 0;
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  child.on("message", (message: any) => {
    if (message.kind === "simulated-email") simulatedEmails++;
  });
  // Attach immediately: shutdown can happen before readiness on startup failure.
  const exited = once(child, "exit");
  void exited.catch(() => {});
  const stop = () => {
    child.kill("SIGTERM");
  };
  signal.addEventListener("abort", stop, { once: true });
  async function close() {
    signal.removeEventListener("abort", stop);
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      const [code] = await exited;
      assert.equal(code, 0, "Mail Holds app process did not exit cleanly");
      assert(!stderr.includes("[test-egress-guard]"), "App attempted external HTTP");
      assert.equal(simulatedEmails, 0, "Mail Holds must not attempt email, even simulated");
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(Error("Mail Holds app startup timed out"));
      }, 60_000);
      const onAbort = () => {
        cleanup();
        reject(Error("Mail Holds app startup interrupted"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      };
      child.once("error", (error) => {
        cleanup();
        reject(error);
      });
      child.once("exit", () => {
        cleanup();
        reject(Error(`Mail Holds app exited before readiness: ${stderr.slice(-1600)}`));
      });
      child.on("message", (message: any) => {
        if (!("port" in message)) return;
        cleanup();
        try {
          assert.equal(message.pid, child.pid);
          registerChildHarnessPort(child, message.port);
          resolve(message.port);
        } catch (error) {
          reject(error);
        }
      });
      if (signal.aborted) onAbort();
    });
    return { origin: `http://127.0.0.1:${port}`, close };
  } catch (error) {
    await close();
    throw error;
  }
}
