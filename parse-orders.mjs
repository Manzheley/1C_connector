import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { appendFile, mkdir } from "node:fs/promises";
import { classifyMessage } from "./lib/classify.mjs";
import { extractCodeFromFilename } from "./lib/code.mjs";
import { decodeCode } from "./lib/configurator.mjs";
import { extractPdfInfo } from "./lib/dimensions.mjs";

const LOG_FILE = new URL("./data/parsed-orders.jsonl", import.meta.url);

function parseLimitArg(argv) {
  const idx = argv.indexOf("--limit");
  if (idx === -1) return 20;
  return Number(argv[idx + 1]) || 20;
}

async function logRecord(record) {
  await mkdir(new URL("./data/", import.meta.url), { recursive: true });
  await appendFile(LOG_FILE, JSON.stringify(record) + "\n", "utf8");
}

async function processAttachment(parsed, code, filename) {
  const attachment = parsed.attachments.find((a) => a.filename === filename);
  if (!attachment) {
    return { status: "needs-human", reason: `вложение ${filename} не найдено при разборе письма` };
  }

  const decoded = await decodeCode(code);
  if (!decoded.ok) {
    return { status: "needs-human", reason: `код не распознан API: ${decoded.reason}` };
  }

  const pdfInfo = await extractPdfInfo(attachment.content);
  if (!pdfInfo.dimensions) {
    return { status: "needs-human", reason: "нет размеров в тексте PDF" };
  }

  return {
    status: "ready",
    model: decoded.spec.model.title,
    widthMm: pdfInfo.dimensions.widthMm,
    heightMm: pdfInfo.dimensions.heightMm,
  };
}

async function main() {
  const limit = parseLimitArg(process.argv.slice(2));

  const client = new ImapFlow({
    host: process.env.MAIL_IMAP_HOST,
    port: 993,
    secure: true,
    auth: { user: process.env.MAIL_IMAP_USER, pass: process.env.MAIL_IMAP_PASS },
    logger: false,
  });

  await client.connect();
  const lock = await client.getMailboxLock("INBOX");
  try {
    const status = await client.status("INBOX", { messages: true });
    const total = status.messages;
    const from = Math.max(1, total - limit + 1);

    for await (const msg of client.fetch(`${from}:${total}`, { source: true })) {
      const parsed = await simpleParser(msg.source);
      const classified = classifyMessage({
        from: parsed.from?.value?.[0]?.address || "",
        subject: parsed.subject || "",
        attachments: parsed.attachments.map((a) => ({ filename: a.filename })),
      });

      if (classified.kind !== "macko-pdf-order") continue;

      const seenCodes = new Set(); // одинаковый код в двух вложениях одного письма - не дублируем
      for (const attachment of parsed.attachments) {
        const code = extractCodeFromFilename(attachment.filename || "");
        if (!code || seenCodes.has(code)) continue;
        seenCodes.add(code);

        const result = await processAttachment(parsed, code, attachment.filename);
        const record = {
          code,
          messageSubject: parsed.subject,
          from: parsed.from?.text,
          date: parsed.date?.toISOString(),
          ...result,
        };
        await logRecord(record);
        console.log(
          `#${msg.seq} код ${code}: ${result.status}` +
            (result.status === "ready" ? ` (${result.model}, ${result.widthMm}x${result.heightMm} мм)` : ` — ${result.reason}`)
        );
      }
    }
  } finally {
    lock.release();
  }
  await client.logout();
}

await main();
