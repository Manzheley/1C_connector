import { extractCodeFromFilename } from "./code.mjs";

export function classifyMessage(msg) {
  const codes = msg.attachments
    .map((a) => extractCodeFromFilename(a.filename))
    .filter((code) => code !== null);

  if (codes.length > 0) {
    return { kind: "macko-pdf-order", codes };
  }

  if (msg.from.toLowerCase().endsWith("@macko.com.ua") && msg.subject.includes("код ")) {
    return { kind: "auto-notification", codes: [] };
  }

  return { kind: "unrelated", codes: [] };
}
