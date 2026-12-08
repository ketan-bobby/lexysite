// Render local documentation only. No app, provider or database requests.
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

const root = process.cwd();
const out = path.join(root, "generated-artifacts/lexy-release-test-pack");
const require = createRequire(path.join(root, "artifacts/lexy/package.json"));
const puppeteer = require("puppeteer");
let executablePath = puppeteer.executablePath();
if (!existsSync(executablePath)) {
  executablePath = execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
}
const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setRequestInterception(true);
  page.on("request", (req) => (/^https?:/.test(req.url()) ? req.abort() : req.continue()));
  await page.setViewport({ width: 1360, height: 1000, deviceScaleFactor: 1 });
  await page.goto(`file://${out}/Lexy-Team-Test-Plan.html`, { waitUntil: "load" });
  const total = await page.$$eval("article", (nodes) => nodes.length);
  if (total !== 279) throw new Error(`Expected 279 cases, got ${total}`);
  await page.select("#lane", "Core acceptance");
  await page.$eval("#lane", (e) => e.dispatchEvent(new Event("input")));
  const core = await page.$$eval("article:not([hidden])", (nodes) => nodes.length);
  if (core !== 128) throw new Error(`Expected 128 core cases, got ${core}`);
  await page.type("#search", "QOR-35");
  const searched = await page.$$eval("article:not([hidden])", (nodes) => nodes.length);
  if (searched !== 1) throw new Error("Case search failed");
  await page.$eval("#search", (e) => {
    e.value = "";
    e.dispatchEvent(new Event("input"));
  });
  await page.select("#lane", "");
  await page.$eval("#lane", (e) => e.dispatchEvent(new Event("input")));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(out, "Test-Pack-Preview.png"), fullPage: false });
  await page.emulateMediaType("print");
  await page.pdf({
    path: path.join(out, "Lexy-Team-Test-Plan.pdf"),
    format: "A4",
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate:
      '<div style="width:100%;font:8px Arial;color:#50627c;padding:0 14mm;display:flex;justify-content:space-between"><span>Lexy + QOR · Team test design · Not executed</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
    margin: { top: "16mm", bottom: "18mm", left: "14mm", right: "14mm" },
  });
  await page.goto(`file://${out}/Lexy-Team-Quick-Start.html`, { waitUntil: "load" });
  await page.pdf({
    path: path.join(out, "Lexy-Team-Quick-Start.pdf"),
    format: "A4",
    printBackground: true,
    margin: { top: "14mm", bottom: "14mm", left: "14mm", right: "14mm" },
  });
  if (errors.length) throw new Error(errors.join("\n"));
  await fs.writeFile(
    path.join(out, "Document-Validation.json"),
    JSON.stringify(
      {
        caseCards: total,
        coreFilterCount: core,
        singleCaseSearchCount: searched,
        pageErrors: errors,
        network: "HTTP(S) blocked; local document only",
        boundary: "Document validation only, not Lexy application testing",
      },
      null,
      2,
    ),
  );
  console.log(`Rendered ${total} case cards; filtering and search passed; PDF created.`);
} finally {
  await browser.close();
}
