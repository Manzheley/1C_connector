import { test } from "node:test";
import assert from "node:assert/strict";
import { extractDimensionsFromText } from "./dimensions.mjs";

test("находит размеры в формате Ш x В мм", () => {
  const r = extractDimensionsFromText("Двері V01\nРозмір: 900 x 2200 мм\nКолір: білий");
  assert.deepEqual(r, { widthMm: 900, heightMm: 2200 });
});

test("находит размеры в формате ШxВ без пробелов", () => {
  const r = extractDimensionsFromText("Габарити 900х2200");
  assert.deepEqual(r, { widthMm: 900, heightMm: 2200 });
});

test("возвращает null, если размеров в тексте нет", () => {
  const r = extractDimensionsFromText("Просто какой-то текст без размеров");
  assert.equal(r, null);
});

test("игнорирует нереалистичные значения (вне диапазона двери)", () => {
  // 50x50 слишком мало для двери - вероятно, это не габариты, а что-то другое
  const r = extractDimensionsFromText("Код товару: 50x50x1234567");
  assert.equal(r, null);
});
