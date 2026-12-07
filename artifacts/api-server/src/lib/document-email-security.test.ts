import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import mammoth from "mammoth";
import { simpleParser } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer";

const require = createRequire(import.meta.url);
const mammothRequire = createRequire(require.resolve("mammoth"));
const mailparserRequire = createRequire(require.resolve("mailparser"));

// Generate tiny synthetic DOCX archives in memory using Mammoth's own ZIP
// dependency. No candidate files, application bootstrap, providers or database.
async function docx(document: string): Promise<Buffer> {
  const JSZip = mammothRequire("jszip");
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file("word/document.xml", document);
  return zip.generateAsync({ type: "nodebuffer" });
}

test("document and email dependency chains use patched versions", () => {
  const xml = mammothRequire("@xmldom/xmldom/package.json").version;
  assert.match(xml, /^0\.8\./);
  assert.ok(Number(xml.split(".")[2]) >= 15);
  assert.equal(require("mammoth/package.json").version, "1.13.0");
  assert.equal(require("mailparser/package.json").version, "3.15.2");
  assert.equal(require("nodemailer/package.json").version, "10.6.3");
  assert.equal(mailparserRequire("nodemailer/package.json").version, "10.6.3");
  assert.equal(mailparserRequire("linkify-it/package.json").version, "6.1.0");
});

test("DOCX résumé extraction preserves Unicode, paragraphs and table text", async () => {
  const buffer = await docx(
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Synthetic résumé — QA Engineer</w:t></w:r></w:p><w:p><w:r><w:t>Skills: TypeScript &amp; SQL; हिन्दी; español</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Experience: 5 years</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  );
  const result = await mammoth.extractRawText({ buffer });
  assert.match(result.value, /Synthetic résumé — QA Engineer\n/);
  assert.match(result.value, /TypeScript & SQL; हिन्दी; español/);
  assert.match(result.value, /Experience: 5 years/);
});

test("malformed DOCX XML and invalid archives reject rather than inventing résumé text", async () => {
  const buffer = await docx(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p duplicate="one" duplicate="two"><w:r><w:t>synthetic</w:t></w:r></w:p></w:body></w:document>',
  );
  await assert.rejects(() => mammoth.extractRawText({ buffer }));
  await assert.rejects(() => mammoth.extractRawText({ buffer: Buffer.from("not a ZIP archive") }));
});

test("email MIME round trip preserves recipients, Unicode, inline images and résumé bytes", async () => {
  const attachment = Buffer.from("%PDF-1.4\nsynthetic résumé fixture\n");
  const inlineImage = Buffer.from("synthetic image bytes");
  const composer = new MailComposer({
    disableFileAccess: true,
    disableUrlAccess: true,
    from: "Lexy <sender@example.invalid>",
    to: "Synthetic Candidate <candidate@example.invalid>",
    replyTo: "recruiter@example.invalid",
    subject: "Interview — résumé review",
    text: "Please review the attached résumé.\nhttps://example.invalid/interview?token=synthetic",
    html: '<p>Employer interview</p><img src="cid:synthetic-logo"><a href="https://example.invalid/interview?token=synthetic">Open interview</a>',
    headers: [
      { key: "List-Unsubscribe", value: "<https://example.invalid/unsubscribe>" },
      { key: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
    ],
    attachments: [
      { filename: "resume.pdf", content: attachment, contentType: "application/pdf" },
      {
        filename: "logo.png",
        content: inlineImage,
        contentType: "image/png",
        cid: "synthetic-logo",
        contentDisposition: "inline",
      },
    ],
  });
  const raw = await composer.compile().build();
  // Match the actual inbound parser option: CID references must stay intact,
  // since the application applies its own attachment/image limits afterwards.
  const parsed = await simpleParser(raw, { skipImageLinks: true });
  assert.equal(parsed.from?.value[0]?.address, "sender@example.invalid");
  assert.ok(parsed.to && !Array.isArray(parsed.to));
  assert.equal(parsed.to.value[0]?.address, "candidate@example.invalid");
  assert.equal(parsed.replyTo?.value[0]?.address, "recruiter@example.invalid");
  assert.equal(parsed.subject, "Interview — résumé review");
  assert.match(parsed.text ?? "", /attached résumé/);
  assert.equal(typeof parsed.html, "string");
  assert.match(String(parsed.html), /src="cid:synthetic-logo"/);
  assert.match(String(parsed.html), /interview\?token=synthetic/);
  assert.match(raw.toString(), /List-Unsubscribe-Post: List-Unsubscribe=One-Click/i);
  const pdf = parsed.attachments.find((item) => item.filename === "resume.pdf");
  const image = parsed.attachments.find((item) => item.cid === "synthetic-logo");
  assert.deepEqual(pdf?.content, attachment);
  assert.deepEqual(image?.content, inlineImage);
  assert.equal(image?.contentDisposition, "inline");
});

test("incoming text-only replies preserve text and generate ordinary links", async () => {
  const parsed = await simpleParser(
    [
      "From: Candidate <candidate@example.invalid>",
      "To: Recruiter <recruiter@example.invalid>",
      "Subject: Re: Interview",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Yes, I am interested.",
      "https://example.invalid/availability",
    ].join("\r\n"),
    { skipImageLinks: true },
  );
  assert.match(parsed.text ?? "", /Yes, I am interested/);
  assert.match(parsed.textAsHtml ?? "", /href="https:\/\/example.invalid\/availability"/);
  assert.equal(parsed.attachments.length, 0);
});

test("outgoing MIME refuses local file and URL content reads", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lexy-mime-security-"));
  try {
    const path = join(directory, "synthetic-marker.txt");
    await writeFile(path, "synthetic marker, not a real secret");
    for (const options of [
      { raw: { path } },
      { raw: { href: "http://127.0.0.1:9/synthetic" } },
      { attachments: [{ filename: "marker.txt", path }] },
    ]) {
      const composer = new MailComposer({
        from: "sender@example.invalid",
        to: "candidate@example.invalid",
        disableFileAccess: true,
        disableUrlAccess: true,
        ...options,
      });
      await assert.rejects(() => composer.compile().build(), /(?:file|url) access rejected/i);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test(
  "crafted email text and address headers complete within a bounded child process",
  { timeout: 15_000 },
  () => {
    // Isolate algorithmic-complexity regressions: a synchronous parser can block
    // an in-process test timeout. The child imports only parsing libraries.
    const result = spawnSync(
      process.execPath,
      [
        "--eval",
        `
const assert = require("node:assert/strict");
const { simpleParser } = require(${JSON.stringify(require.resolve("mailparser"))});
(async () => {
  const malformedAddress = " >" + ">[x][x]".repeat(40000);
  const text = "mailto:".repeat(12000) + "\\n" + "a@b.com\\n".repeat(16000);
  const raw = "From: " + malformedAddress + "\\r\\nTo: recipient@example.invalid\\r\\nSubject: synthetic\\r\\nContent-Type: text/plain\\r\\n\\r\\n" + text;
  const parsed = await simpleParser(raw, { skipImageLinks: true });
  assert.equal(parsed.subject, "synthetic");
  assert.ok(parsed.text.includes("mailto:"));
})().catch(() => { process.exitCode = 1; });
`,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    assert.equal(result.error, undefined, "parser exceeded the isolated time budget");
    assert.equal(result.signal, null);
    assert.equal(result.status, 0, result.stderr);
  },
);
