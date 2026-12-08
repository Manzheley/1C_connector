import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyMessage } from "./classify.mjs";

test("письмо с MACKO PDF вложением -> macko-pdf-order с кодом", () => {
  const r = classifyMessage({
    from: "o.pefteeva@goodwin.ua",
    subject: "заказ",
    attachments: [{ filename: "MACKO_AB22.AJAA.AA4_J-0000.0o.pdf" }, { filename: "986695 (МАСКО).xlsx" }],
  });
  assert.equal(r.kind, "macko-pdf-order");
  assert.deepEqual(r.codes, ["AB22AJAAAA4J00000o"]);
});

test("авто-уведомление канала 1 (info@macko.com.ua, код в теме) -> auto-notification", () => {
  const r = classifyMessage({
    from: "info@macko.com.ua",
    subject: "Новый заказ от Columna, Бельцы, код AA11AEAERR1J00000o",
    attachments: [],
  });
  assert.equal(r.kind, "auto-notification");
});

test("обычное письмо без вложений -> unrelated", () => {
  const r = classifyMessage({ from: "friend@example.com", subject: "Привет!", attachments: [] });
  assert.equal(r.kind, "unrelated");
});

test("письмо с несколькими MACKO PDF -> все коды собраны", () => {
  const r = classifyMessage({
    from: "client@example.com",
    subject: "заказ на 2 двери",
    attachments: [
      { filename: "MACKO_AA2M.BTAA.AA1_J-0000.01.pdf" },
      { filename: "MACKO_ABB1.AJAS.AAW_J-0000.0o.pdf" },
    ],
  });
  assert.equal(r.kind, "macko-pdf-order");
  assert.equal(r.codes.length, 2);
});
