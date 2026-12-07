import { test } from "node:test";
import assert from "node:assert/strict";
import { extractCodeFromFilename } from "./code.mjs";

test("извлекает код из реального имени файла (подтверждено API)", () => {
  assert.equal(
    extractCodeFromFilename("MACKO_AA2M.BTAA.AA1_J-0000.01.pdf"),
    "AA2MBTAAAA1J000001"
  );
});

test("извлекает код из имени с нестандартной пунктуацией (двойное подчёркивание)", () => {
  // подтверждено совпадением с независимым авто-уведомлением канала 1 (письмо #256)
  assert.equal(
    extractCodeFromFilename("MACKO_CQ11.ABAB.AA3__-J-00.000o.pdf"),
    "CQ11ABABAA3J00000o"
  );
});

test("возвращает null для файла без префикса MACKO_", () => {
  assert.equal(extractCodeFromFilename("986695 (МАСКО).xlsx"), null);
});

test("возвращает null для случайного PDF без кода", () => {
  assert.equal(extractCodeFromFilename("рахунок.pdf"), null);
});

test("возвращает null для кода неправильной длины (повреждённое имя)", () => {
  assert.equal(extractCodeFromFilename("MACKO_AA.pdf"), null);
});
