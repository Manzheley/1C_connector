import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { writeFile, mkdir } from "node:fs/promises";

const client = new ImapFlow({
  host: process.env.MAIL_IMAP_HOST,
  port: 993,
  secure: true,
  auth: { user: process.env.MAIL_IMAP_USER, pass: process.env.MAIL_IMAP_PASS },
  logger: false,
});

const targetSeq = process.argv[2];
const outDir = process.argv[3] || "/tmp/mail_attachments";
await mkdir(outDir, { recursive: true });

await client.connect();
const lock = await client.getMailboxLock("INBOX");
try {
  for await (const msg of client.fetch(targetSeq, { source: true })) {
    const parsed = await simpleParser(msg.source);
    console.log(`Письмо #${targetSeq}: тема "${parsed.subject}", от ${parsed.from?.text}`);
    console.log(`Текст письма (первые 500 симв.): ${(parsed.text || "").slice(0, 500)}`);
    for (const att of parsed.attachments) {
      const safeName = att.filename.replace(/[^\w.\-()а-яА-ЯіІїЇєЄ ]/g, "_");
      const path = `${outDir}/${targetSeq}_${safeName}`;
      await writeFile(path, att.content);
      console.log(`  Вложение сохранено: ${path} (${att.content.length} байт)`);
    }
  }
} finally {
  lock.release();
}
await client.logout();
