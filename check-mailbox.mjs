import { ImapFlow } from "imapflow";

const client = new ImapFlow({
  host: process.env.MAIL_IMAP_HOST,
  port: 993,
  secure: true,
  auth: {
    user: process.env.MAIL_IMAP_USER,
    pass: process.env.MAIL_IMAP_PASS,
  },
  logger: false,
});

await client.connect();
console.log("Подключение успешно, залогинились как", process.env.MAIL_IMAP_USER);

const lock = await client.getMailboxLock("INBOX");
try {
  const status = await client.status("INBOX", { messages: true, unseen: true });
  console.log(`Всего писем в INBOX: ${status.messages}, непрочитанных: ${status.unseen}`);

  console.log("\n--- Последние 15 писем (тема, отправитель, есть ли PDF-вложение) ---");
  const total = status.messages;
  const from = Math.max(1, total - 14);
  for await (const msg of client.fetch(`${from}:${total}`, { envelope: true, bodyStructure: true })) {
    const hasAttachment = JSON.stringify(msg.bodyStructure).includes('"attachment"');
    const pdfNames = [];
    function walk(node) {
      if (!node) return;
      if (node.disposition === "attachment" && node.dispositionParameters?.filename) {
        pdfNames.push(node.dispositionParameters.filename);
      }
      if (node.childNodes) node.childNodes.forEach(walk);
    }
    walk(msg.bodyStructure);
    console.log(
      `#${msg.seq} | ${msg.envelope.date?.toISOString().slice(0, 10)} | от: ${msg.envelope.from?.[0]?.address} | тема: "${msg.envelope.subject}" | вложения: ${pdfNames.join(", ") || (hasAttachment ? "есть, без имени" : "нет")}`
    );
  }
} finally {
  lock.release();
}

await client.logout();
