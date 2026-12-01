/** Private disposable cluster ownership and exact-run recovery. No app DB imports. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";

const exec = promisify(execFile);
const base = new URL("../../../generated-artifacts/session-logout/", import.meta.url);
const runPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function paths(runId) {
  assert.match(runId, runPattern, "Expected one exact journaled run ID");
  const root = fileURLToPath(new URL(`${runId}/`, base));
  // Unix socket paths have a 107-byte limit. Only the transient socket lives
  // outside the workspace; durable cluster ownership stays in the journal.
  return { root, directory: `${root}data`, socket: `/tmp/lx-logout-${runId}` };
}
const environment = (root) => ({ PATH: process.env.PATH, HOME: root, LANG: "C", TZ: "UTC" });
const ctl = (p, args) =>
  exec("pg_ctl", ["-D", p.directory, "-w", "-t", "15", ...args], {
    env: environment(p.root),
    timeout: 25_000,
  });
function alive(pid) {
  assert(Number.isInteger(pid) && pid > 0, "Invalid fixture owner");
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}
export async function createLogoutCluster() {
  const runId = randomUUID();
  const p = paths(runId);
  await mkdir(p.root, { recursive: true, mode: 0o700 });
  const journal = {
    runId,
    ownerPid: process.pid,
    initialized: false,
    socketOwned: false,
    systemIdentifier: null,
  };
  // Write before initdb/start; no password, signing secret, token or hash here.
  const save = () => writeFile(`${p.root}owner.json`, JSON.stringify(journal), { mode: 0o600 });
  await writeFile(`${p.root}owner.json`, JSON.stringify(journal), { mode: 0o600, flag: "wx" });
  try {
    await mkdir(p.socket, { mode: 0o700 });
    journal.socketOwned = true;
    await save();
    await exec(
      "initdb",
      ["-D", p.directory, "-U", "logout_fixture", "-A", "trust", "--no-locale", "--encoding=UTF8"],
      { env: environment(p.root), timeout: 20_000 },
    );
    const control = await exec("pg_controldata", [p.directory], { env: environment(p.root) });
    journal.systemIdentifier = control.stdout.match(/Database system identifier:\s+(\d+)/)?.[1];
    assert(journal.systemIdentifier, "Missing private cluster identity");
    journal.initialized = true;
    await save();
    await ctl(p, [
      "-l",
      `${p.root}postgres.log`,
      "-o",
      `-k ${p.socket} -c listen_addresses='' -c shared_buffers=16MB -c max_connections=12`,
      "start",
    ]);
    const pool = new pg.Pool({
      host: p.socket,
      user: "logout_fixture",
      database: "postgres",
      max: 2,
    });
    try {
      assert.equal((await pool.query("SHOW data_directory")).rows[0].data_directory, p.directory);
      assert.equal((await pool.query("SHOW listen_addresses")).rows[0].listen_addresses, "");
      assert.equal(
        (await pool.query("SELECT system_identifier::text FROM pg_control_system()")).rows[0]
          .system_identifier,
        journal.systemIdentifier,
      );
      await pool.query("CREATE TABLE fixture_owner (run_id text PRIMARY KEY)");
      await pool.query("INSERT INTO fixture_owner VALUES ($1)", [runId]);
    } finally {
      await pool.end();
    }
    return { ...p, ...journal };
  } catch (error) {
    // Leave the exact non-secret journal for explicit recovery if cleanup fails.
    await cleanupLogoutCluster(runId);
    throw error;
  }
}
export async function cleanupLogoutCluster(runId) {
  const p = paths(runId);
  const journal = JSON.parse(await readFile(`${p.root}owner.json`, "utf8"));
  assert.equal(journal.runId, runId, "Altered fixture ownership");
  assert(
    journal.ownerPid === process.pid || !alive(journal.ownerPid),
    "Recorded fixture owner is still alive",
  );
  if (journal.complete) {
    // Never delete a recreated cluster after completing this run.
    await assert.rejects(readFile(`${p.directory}/PG_VERSION`), { code: "ENOENT" });
    return;
  }
  if (journal.initialized) {
    const control = await exec("pg_controldata", [p.directory], { env: environment(p.root) });
    assert.equal(
      control.stdout.match(/Database system identifier:\s+(\d+)/)?.[1],
      journal.systemIdentifier,
      "Private cluster identity changed; manual review required",
    );
    let postmaster;
    try {
      postmaster = await readFile(`${p.directory}/postmaster.pid`, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (postmaster) {
      const lines = postmaster.split("\n");
      assert.equal(lines[1], p.directory, "Unexpected postmaster ownership");
      assert.equal(lines[4], p.socket, "Unexpected postmaster socket");
      await ctl(p, ["stop", "-m", "immediate"]);
    }
  } else {
    // An interrupted initdb is not proof of a safe-to-stop running cluster.
    await assert.rejects(readFile(`${p.directory}/postmaster.pid`), { code: "ENOENT" });
  }
  await rm(p.directory, { recursive: true, force: true });
  if (journal.socketOwned) await rm(p.socket, { recursive: true, force: true });
  await assert.rejects(readFile(`${p.directory}/PG_VERSION`), { code: "ENOENT" });
  journal.complete = true;
  await writeFile(`${p.root}owner.json`, JSON.stringify(journal), { mode: 0o600 });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 3, "Use --cleanup=EXACT_RUN_ID");
  const match = /^--cleanup=(.+)$/.exec(process.argv[2]);
  assert(match, "Use --cleanup=EXACT_RUN_ID");
  await cleanupLogoutCluster(match[1]);
  console.log("PASS exact private logout cluster stopped and removed");
}
