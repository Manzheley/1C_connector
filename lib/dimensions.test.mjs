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

test("не принимает голое NNNNxNNNN без контекста размеров (ревью: ложное срабатывание)", () => {
  // Артикул/серийник в допустимом диапазоне, но без слова "розмір"/"габарит" рядом -
  // не должны угадывать, что это габариты двери
  const r = extractDimensionsFromText("Накладна №2500x2900 від постачальника");
  assert.equal(r, null);
});

test("находит размеры в реальном формате PDF-спецификации MACKO (Ш/В метки, без разделителя)", () => {
  // Реальный текст из письма #254 (MACKO_GDB1.AJAS.AA4_J-0000.0o.pdf), после pdf-parse
  // строки склеиваются без пробела: "...Т 48 ммШ 1000 ммВ 2100 мм..."
  const r = extractDimensionsFromText(
    "Розмір дверей (товщина*ширина*висота)Т 48 ммШ 1000 ммВ 2100 мм\nВид ззовні"
  );
  assert.deepEqual(r, { widthMm: 1000, heightMm: 2100 });
});
