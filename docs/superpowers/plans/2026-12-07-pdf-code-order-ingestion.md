# PDF-код Order Ingestion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Читать почтовый ящик заказов, находить письма с PDF-вложением формата конфигуратора MACKO, доставать код конфигурации, подтверждать его через публичный API, вытаскивать габаритные размеры, и выдавать структурированный "заказ готов" или "нужен человек" — без реальной отправки заказа в 1С (эта часть отложена до получения Bearer-токена).

**Architecture:** Чистые модули-утилиты (классификация письма, извлечение кода, вызов API конфигуратора, извлечение размеров из текста PDF) с юнит-тестами без сети, плюс один оркестрирующий скрипт, который реально подключается к IMAP и прогоняет через них живые письма, пишет результат в JSONL-лог.

**Tech Stack:** Node.js (ESM), imapflow (уже установлен), mailparser (уже установлен), pdf-parse (добавить), node:test + node:assert/strict.

**Spec:** Решения зафиксированы в переписке с Владимиром (см. память агента, раздел "Коннектор 1С", записи от 04-07.12.2026). Ключевые факты:
- Формат имени вложения: `MACKO_<16 произвольных букв/цифр с точками/подчёркиваниями/дефисами>.pdf` — после удаления всех `.`, `_`, `-` получается 18-символьный код конфигурации.
- Подтверждено на реальных данных: код из письма #259 (`MACKO_CQ11.ABAB.AA3__-J-00.000o.pdf` → `CQ11ABABAA3J00000o`) совпадает с кодом из независимого авто-уведомления канала 1 для того же заказа (письмо #256: "код CQ11ABABAA3J00000o").
- `GET https://app.macko.com.ua/api1/decode/?code=<код>` — публичный, без авторизации, возвращает JSON-спецификацию двери.
- Письма от `info@macko.com.ua` с "Новый заказ от ..., код ..." в теме — это уведомления уже обработанного канала 1, их нужно узнавать и пропускать, не обрабатывать как новый заказ.
- `POST /api1/order/` требует Bearer-токен — вне рамок этой итерации.

## Global Constraints
- Node.js ESM (`"type": "module"` уже в package.json проекта).
- Никаких новых зависимостей с нативной компиляцией (нет root для системных библиотек на этом сервере) — только чистые JS/WASM npm-пакеты.
- Сеть/IMAP/API-вызовы — не в юнит-тестах; юнит-тесты только на чистых функциях.
- Любая неоднозначность (код не декодируется, нет размеров, несколько вложений непонятного типа) → результат `needs-human`, никогда не додумывать значения.

## Review Focus
- Письмо вообще без вложения `MACKO_*.pdf` (обычное личное письмо, канал-1-уведомление) — должно быть тихо пропущено, не попадать в лог как ошибка.
- Письмо-уведомление канала 1 (`info@macko.com.ua`, код прямо в теме) — должно классифицироваться отдельно и НЕ обрабатываться как новый заказ для ручного ввода.
- PDF-вложение с именем, которое после очистки даёт код, но API возвращает ошибку (битый/неактивный код) — `needs-human` с причиной, не падать всем скриптом.
- Несколько `MACKO_*.pdf` вложений в одном письме (заказ на несколько дверей) — каждое обрабатывается независимо, не берётся только первое.
- Не удаётся извлечь размеры из текста PDF (отсканированный/картиночный PDF без текстового слоя) — `needs-human` с причиной "нет текстового слоя/размеров", код всё равно выводится для справки.

---

## Task 1: Извлечение кода конфигурации из имени файла

**Files:**
- Create: `lib/code.mjs`
- Test: `lib/code.test.mjs`

**Interfaces:**
- Produces: `extractCodeFromFilename(filename: string): string | null`

- [ ] **Step 1: Write the failing test**

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/code.test.mjs`
Expected: FAIL — `extractCodeFromFilename is not a function` (файла `lib/code.mjs` ещё нет)

- [ ] **Step 3: Implement `extractCodeFromFilename(filename: string): string | null` in `lib/code.mjs`**

Логика: проверить, что имя (без учёта регистра) начинается с `MACKO_` и заканчивается на `.pdf`; взять то, что между ними; удалить все символы `.`, `_`, `-`; если получившаяся строка не ровно 18 символов букв/цифр — вернуть `null`, иначе вернуть её as-is (регистр сохранять как в файле).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/code.test.mjs`
Expected: PASS (5/5)

- [ ] **Step 5: Commit**

```bash
git add lib/code.mjs lib/code.test.mjs
git commit -m "feat: извлечение кода конфигурации из имени PDF-вложения"
```

---

## Task 2: Классификация писем

**Files:**
- Create: `lib/classify.mjs`
- Test: `lib/classify.test.mjs`

**Interfaces:**
- Consumes: `extractCodeFromFilename` из Task 1
- Produces: `classifyMessage(msg: { from: string, subject: string, attachments: {filename: string}[] }): { kind: "macko-pdf-order" | "auto-notification" | "unrelated", codes: string[] }`

- [ ] **Step 1: Write the failing test**

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/classify.test.mjs`
Expected: FAIL — `classify.mjs` не существует

- [ ] **Step 3: Implement `classifyMessage(msg): {kind, codes}` in `lib/classify.mjs`**

Логика: сначала собрать `codes` через `extractCodeFromFilename` по всем attachments, отбросить `null`. Если `codes.length > 0` → `kind: "macko-pdf-order"`. Иначе если `from` оканчивается на `@macko.com.ua` И `subject` содержит подстроку `"код "` → `kind: "auto-notification"`. Иначе `kind: "unrelated"`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/classify.test.mjs`
Expected: PASS (4/4)

- [ ] **Step 5: Commit**

```bash
git add lib/classify.mjs lib/classify.test.mjs
git commit -m "feat: классификация писем (заказ/авто-уведомление/не относится)"
```

---

## Task 3: Клиент API конфигуратора (`/decode/`)

**Files:**
- Create: `lib/configurator.mjs`
- Test: `lib/configurator.test.mjs`

**Interfaces:**
- Produces: `async decodeCode(code: string, fetchImpl = fetch): Promise<{ ok: true, spec: object } | { ok: false, reason: string }>`

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeCode } from "./configurator.mjs";

test("успешный decode возвращает spec", async () => {
  const fakeFetch = async (url) => {
    assert.ok(url.includes("code=AA23AAAAAA1J00000o"));
    return { ok: true, json: async () => ({ shape: { id: "1" }, model: { id: "8", title: "V01" } }) };
  };
  const r = await decodeCode("AA23AAAAAA1J00000o", fakeFetch);
  assert.equal(r.ok, true);
  assert.equal(r.spec.model.title, "V01");
});

test("HTTP-ошибка -> ok:false с причиной", async () => {
  const fakeFetch = async () => ({ ok: false, status: 500 });
  const r = await decodeCode("плохойкод", fakeFetch);
  assert.equal(r.ok, false);
  assert.match(r.reason, /500|HTTP/);
});

test("пустой ответ (код не найден) -> ok:false", async () => {
  const fakeFetch = async () => ({ ok: true, json: async () => ({}) });
  const r = await decodeCode("AA00000000000000000", fakeFetch);
  assert.equal(r.ok, false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/configurator.test.mjs`
Expected: FAIL — `configurator.mjs` не существует

- [ ] **Step 3: Implement `decodeCode(code, fetchImpl = fetch)` in `lib/configurator.mjs`**

URL: `` `https://app.macko.com.ua/api1/decode/?code=${encodeURIComponent(code)}` ``. Если `!res.ok` → `{ ok: false, reason: `HTTP ${res.status}` }`. Распарсить JSON; если в ответе нет ключа `model` или `shape` → `{ ok: false, reason: "пустой/непонятный ответ API" }`. Иначе `{ ok: true, spec: json }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/configurator.test.mjs`
Expected: PASS (3/3)

- [ ] **Step 5: Commit**

```bash
git add lib/configurator.mjs lib/configurator.test.mjs
git commit -m "feat: клиент публичного API /decode/ конфигуратора MACKO"
```

---

## Task 4: Извлечение габаритных размеров из текста PDF

**Files:**
- Create: `lib/dimensions.mjs`
- Test: `lib/dimensions.test.mjs`
- Modify: `package.json` (добавить зависимость `pdf-parse`)

**Interfaces:**
- Produces:
  - `extractDimensionsFromText(text: string): { widthMm: number, heightMm: number } | null` — чистая функция, юнит-тестируется без PDF
  - `async extractPdfInfo(buffer: Buffer): Promise<{ text: string, dimensions: ReturnType<typeof extractDimensionsFromText> }>` — тонкая обёртка над `pdf-parse`, не юнит-тестируется (нет стабильного PDF-образца под рукой), проверяется вручную на живых письмах в Task 5

- [ ] **Step 1: Write the failing test**

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/dimensions.test.mjs`
Expected: FAIL — `dimensions.mjs` не существует

- [ ] **Step 3: Implement `extractDimensionsFromText(text)` in `lib/dimensions.mjs`**

Регулярка вида `/(\d{3,4})\s*[xхХX×]\s*(\d{3,4})/` по тексту; взять первое совпадение, где оба числа попадают в реалистичный диапазон двери (300–3000 мм, по данным `min_model_width`/`min_model_height` из `/decode/`, которые начинаются от ~350); иначе `null`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/dimensions.test.mjs`
Expected: PASS (4/4)

- [ ] **Step 5: Add `pdf-parse`, implement `extractPdfInfo(buffer)`, commit**

```bash
npm install pdf-parse
```

`extractPdfInfo`: `const data = await pdfParse(buffer); return { text: data.text, dimensions: extractDimensionsFromText(data.text) };`

```bash
git add lib/dimensions.mjs lib/dimensions.test.mjs package.json package-lock.json
git commit -m "feat: извлечение габаритных размеров из текста PDF"
```

---

## Task 5: Оркестрирующий скрипт разбора почты

**Files:**
- Create: `parse-orders.mjs`
- Create: `data/.gitkeep`
- Modify: `.gitignore` (добавить `data/*.jsonl`, `node_modules/`)

**Interfaces:**
- Consumes: `classifyMessage` (Task 2), `decodeCode` (Task 3), `extractPdfInfo` (Task 4), вложения через `mailparser` (уже установлен)
- Produces: CLI-скрипт, не экспортирует функции для других задач; пишет в `data/parsed-orders.jsonl`

- [ ] **Step 1: Написать скрипт**

Логика: подключиться по IMAP (`MAIL_IMAP_HOST/USER/PASS` из окружения) → взять последние N писем (параметр `--limit`, по умолчанию 20) → распарсить каждое через `mailparser` → `classifyMessage` → если `kind !== "macko-pdf-order"` пропустить без записи в лог → для каждого найденного кода: `decodeCode`, если `ok:false` — записать запись со `status: "needs-human"` и причиной; если `ok:true` — скачать соответствующее PDF-вложение, прогнать через `extractPdfInfo`, если `dimensions === null` — `status: "needs-human"` (причина "нет размеров в тексте PDF"), иначе `status: "ready"` с полями `{ code, model: spec.model.title, widthMm, heightMm, messageSubject, from, date }`. Каждая запись — одна строка JSONL в `data/parsed-orders.jsonl`, плюс короткая строка в stdout на каждое письмо.

- [ ] **Step 2: Запустить вручную на реальном ящике и проверить вывод**

Run: `node parse-orders.mjs --limit 20`
Expected: в stdout по каждому из писем #251/#253/#254/#259 (известные MACKO PDF из текущего ящика) — строка со `status: ready` или `needs-human` с понятной причиной; письма #248/#249/#250/#252/#255/#256/#257/#258/#260/#261/#262 не создают записей (не тот тип).

- [ ] **Step 3: Commit**

```bash
git add parse-orders.mjs data/.gitkeep .gitignore
git commit -m "feat: скрипт разбора почты на заказы с PDF-кодом (без отправки в 1С)"
```

---

## Self-Review

1. **Spec coverage:** классификация писем (Task 2), извлечение кода (Task 1), проверка через API (Task 3), размеры (Task 4), сведение в оркестратор с выводом ready/needs-human (Task 5) — всё закрыто. Отправка в `/order/` сознательно не входит (нет токена).
2. **Step scan:** шаги содержат точные сигнатуры и тестовые значения; тела функций не прописаны там, где их однозначно определяют тесты.
3. **Type consistency:** `classifyMessage` использует `extractCodeFromFilename` из Task 1 без изменений сигнатуры; `parse-orders.mjs` использует ровно те сигнатуры, что объявлены в Interfaces задач 2-4.
4. **Review Focus:** все 5 пунктов покрыты тестами (Task 1 — код не нужной длины; Task 2 — unrelated/auto-notification/несколько вложений; Task 3 — HTTP-ошибка и пустой ответ; Task 4 — отсутствие размеров). Пятый пункт (несколько вложений) явно протестирован в Task 2, четвёртый (нет текстового слоя) — в Task 5 как ручная проверка, поскольку требует реального PDF.
5. **Proportion:** план содержит сигнатуры и тестовые ожидания, а не готовый код реализации — пропорционально объёму работы.
