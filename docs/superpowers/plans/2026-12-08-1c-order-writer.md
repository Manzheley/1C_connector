# 1C Order Writer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Взять уже распарсенный заказ (decode-спецификация двери + ширина/высота из `parse-orders.mjs`) и подготовить/записать документ `Document_ЗаказПокупателя` в 1С через OData — с подбором договора, подбором-или-созданием номенклатуры и характеристики, генерацией Артикула и Наименования по подтверждённым формулам, и безопасным дефолтным dry-run режимом.

**Architecture:** Чистые функции без сети для всего, что является чистой логикой (дата, формулы Артикула/Наименования, перевод decode-спецификации в имена атрибутов 1С), плюс набор модулей, обёрнутых над общим OData-клиентом с инъекцией зависимости (как `decodeCode(code, fetchImpl)` уже делает в этом проекте), плюс оркестратор `order-writer.mjs`. Везде, где прямое соответствие "имя значения из decode API" → "GUID в 1С" не подтверждено на живых данных — функция возвращает `needs-human`, а не угадывает.

**Tech Stack:** Node.js (ESM), встроенный `fetch`, `node:test` + `node:assert/strict`. Без новых npm-зависимостей.

**Spec:** `docs/1c-order-business-rules.md` (этот репозиторий) — источник истины для всех формул и правил ниже; план реализует именно его. Коротко:
- Организация (ТОВ МАСКО) `Ref_Key` = `34ecda62-a025-11ea-9c37-00155d2c2c02`.
- Хозяйственная операция `Ref_Key` = `1290c074-a0ad-11ea-9c37-00155d2c2c02`, `ВидОперации` = `"ЗаказНаПродажу"`.
- Дата документа = дата письма; выходной (сб/вс) → предыдущая пятница.
- Договор — `InformationRegister_ОсновныеДоговорыКонтрагента` по ключу (Организация, Контрагент, `ВидДоговора='СПокупателем'`) → `Договор_Key`.
- Табличная часть "Запасы": `Номенклатура` (составной тип, строка-GUID + `Номенклатура_Type`), `Характеристика_Key`, `Количество` (всегда 1 — одна дверь = одна строка).
- Номенклатура имеет 9 доп.реквизитов: Модель, Система, Толщина, Материал, ЦветНаружный, ЦветВнутренний, СтруктураСтекла, INOX, ЦветНарВнутр. Если по всем 9 есть идентичная карточка — использовать её, иначе создать новую. То же для характеристики (размер) у этой номенклатуры.
- Артикул (11 символов, `XXXX.XXXX.XXX`) = `Модель.ВАртикуле + Толщина.ВАртикуле + Материал.ВАртикуле` + `.` + `ЦветНаружный.ВАртикуле + ЦветВнутренний.ВАртикуле` + `.` + `СтруктураСтекла(значение).ПолноеНаименование + INOX.ВАртикуле`. Коды для Модель/Толщина/Материал/ЦветНаружный/ЦветВнутренний/INOX — из `Catalog_ИНТ_<Имя>.ВАртикуле`, связь через `ЗначениеСвойства_Key`.
- Наименование = `"Дверна панель"` + (`" алюмінієва"`, если Материал начинается на `"ALU"`) + `", модель " + Модель`.

## Global Constraints
- Node.js ESM (`"type": "module"` уже в `package.json`).
- Никаких новых зависимостей — только встроенный `fetch`.
- Сеть/OData-вызовы не в юнит-тестах напрямую: каждая функция, которая ходит в сеть, принимает `odata`-клиент (или `fetchImpl`) как параметр, юнит-тесты передают фейковую реализацию.
- Любая неоднозначность (имя атрибута не находится в справочнике 1С, договора нет, неизвестный `construction_type`) → `{ status: "needs-human", reason }`, никогда не угадывать и не записывать частично определённые данные.
- `$filter` в этой базе Masko_UNF_test ненадёжен: работает `substringof(...)` на `Catalog_Номенклатура.Description` (подтверждено на практике), НЕ работает `eq guid'...'` на простых `_Key`-полях у `Catalog_ДоговорыКонтрагентов`, у регистров и у `Catalog_ИНТ_*` (подтверждено ошибкой `"Операція не дозволена у реченні ГДЕ"`). Для всех справочников `Catalog_ИНТ_*` (≤150 строк) — загружать целиком (`$top=500`) и искать на стороне кода. Для `Catalog_ХарактеристикиНоменклатуры` (потенциально огромный) — НЕ делать full-table scan; см. Task 7.
- **Вне рамок этого плана (явно отложено):** определение `Контрагент_Key` по email-адресу отправителя письма — механизм сопоставления email → контрагент не исследован. `order-writer.mjs` принимает уже готовый `counterpartyKey` как входной параметр, не выводит его из письма сам.
- Реальная запись в 1С (`dryRun: false`) — только по явному флагу, дефолт везде `dryRun: true`.

## Review Focus
- Decoded-имя атрибута (цвет/модель/etc.) не находит точного совпадения в соответствующем справочнике 1С (как устаревший цвет карточки B05) → `needs-human`, не писать пустой/угаданный код.
- Письмо с несколькими позициями (несколько PDF-кодов) — если хотя бы одна позиция `needs-human`, весь заказ должен стать `needs-human` целиком; нельзя записать документ с частью строк.
- Дата получения — ОБА случая выходного (субота И воскресенье) сдвигаются на предыдущую пятницу, не только один из двух.
- Неизвестный `construction_type` (новый тип конструкции, которого ещё нет в таблице соответствий) → `needs-human`, не писать пустую/угаданную "Систему" в номенклатуру.
- `dryRun` по умолчанию `true` везде по цепочке вызовов — забытый флаг не должен приводить к реальной записи в базу.

---

## Task 1: OData-клиент

**Files:**
- Create: `lib/odata-client.mjs`
- Test: `lib/odata-client.test.mjs`

**Interfaces:**
- Produces:
  - `createODataClient({ baseUrl, user, pass, fetchImpl = fetch }): ODataClient`
  - `ODataClient.getByKey(entitySet: string, keyExpr: string): Promise<object>`
  - `ODataClient.getAll(entitySet: string, { select, top = 500 } = {}): Promise<object[]>`
  - `ODataClient.create(entitySet: string, body: object): Promise<object>`
  - `ODataClient.patchByKey(entitySet: string, keyExpr: string, body: object): Promise<object>`
  - Все методы бросают `Error` с текстом `odata.error.message.value`, если ответ содержит `odata.error`.

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { createODataClient } from "./odata-client.mjs";

function fakeFetch(responses) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      const body = responses.shift();
      return { ok: true, status: 200, json: async () => body };
    },
  };
}

test("getByKey строит URL с $format=json и возвращает тело ответа", async () => {
  const { fetchImpl, calls } = fakeFetch([{ Ref_Key: "abc" }]);
  const client = createODataClient({ baseUrl: "http://x/odata/standard.odata/", user: "u", pass: "p", fetchImpl });
  const r = await client.getByKey("Catalog_Номенклатура", "guid'abc'");
  assert.equal(r.Ref_Key, "abc");
  assert.match(calls[0].url, /Catalog_Номенклатура\(guid'abc'\)\?\$format=json/);
});

test("getAll возвращает value[] и подставляет $top и $select", async () => {
  const { fetchImpl, calls } = fakeFetch([{ value: [{ a: 1 }, { a: 2 }] }]);
  const client = createODataClient({ baseUrl: "http://x/odata/standard.odata/", user: "u", pass: "p", fetchImpl });
  const r = await client.getAll("Catalog_ИНТ_Модель", { select: "Description,ВАртикуле", top: 500 });
  assert.equal(r.length, 2);
  assert.match(calls[0].url, /\$top=500/);
  assert.match(calls[0].url, /\$select=Description%2C%D0%92%D0%90%D1%80%D1%82%D0%B8%D0%BA%D1%83%D0%BB%D0%B5/);
});

test("create делает POST с JSON-телом и Basic auth заголовком", async () => {
  const { fetchImpl, calls } = fakeFetch([{ Ref_Key: "new-guid" }]);
  const client = createODataClient({ baseUrl: "http://x/odata/standard.odata/", user: "u", pass: "p", fetchImpl });
  const r = await client.create("Document_ЗаказПокупателя", { Комментарий: "тест" });
  assert.equal(r.Ref_Key, "new-guid");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(JSON.parse(calls[0].init.body).Комментарий, "тест");
  assert.match(calls[0].init.headers.Authorization, /^Basic /);
});

test("бросает Error с текстом odata.error, если ответ содержит ошибку", async () => {
  const { fetchImpl } = fakeFetch([{ "odata.error": { message: { value: "Операція не дозволена" } } }]);
  const client = createODataClient({ baseUrl: "http://x/odata/standard.odata/", user: "u", pass: "p", fetchImpl });
  await assert.rejects(() => client.getByKey("X", "guid'1'"), /Операція не дозволена/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/odata-client.test.mjs`
Expected: FAIL — `odata-client.mjs` не существует

- [ ] **Step 3: Implement `createODataClient` in `lib/odata-client.mjs`**

Basic auth заголовок: `` `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` ``. Все методы собирают URL как `` `${baseUrl}${entitySet}${keyExpr ? `(${keyExpr})` : ""}?$format=json${...}` ``, вызывают `fetchImpl`, парсят JSON, если в теле есть `"odata.error"` — бросают `Error(body["odata.error"].message.value)`, иначе для `getAll` возвращают `body.value`, для остальных — всё тело. `patchByKey` — метод `PATCH`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/odata-client.test.mjs`
Expected: PASS (4/4)

- [ ] **Step 5: Commit**

```bash
git add lib/odata-client.mjs lib/odata-client.test.mjs
git commit -m "feat: общий OData-клиент для записи заказов в 1С"
```

---

## Task 2: Дата документа (выходной → предыдущий рабочий день)

**Files:**
- Create: `lib/order-date.mjs`
- Test: `lib/order-date.test.mjs`

**Interfaces:**
- Produces: `resolveOrderDate(receivedAtIso: string): string` — возвращает дату `"YYYY-MM-DD"`.

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveOrderDate } from "./order-date.mjs";

test("будний день — дата без изменений", () => {
  assert.equal(resolveOrderDate("2026-12-08T10:00:00.000Z"), "2026-12-08"); // вторник
});

test("субота — сдвигается на пятницу", () => {
  assert.equal(resolveOrderDate("2026-12-05T10:00:00.000Z"), "2026-12-04");
});

test("воскресенье — сдвигается на пятницу", () => {
  assert.equal(resolveOrderDate("2026-12-06T10:00:00.000Z"), "2026-12-04");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/order-date.test.mjs`
Expected: FAIL — `order-date.mjs` не существует

- [ ] **Step 3: Implement `resolveOrderDate(receivedAtIso)` in `lib/order-date.mjs`**

`new Date(receivedAtIso).getUTCDay()`: `0` (вс) → минус 2 дня, `6` (сб) → минус 1 день, иначе без изменений. Вернуть `YYYY-MM-DD` через `toISOString().slice(0, 10)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/order-date.test.mjs`
Expected: PASS (3/3)

- [ ] **Step 5: Commit**

```bash
git add lib/order-date.mjs lib/order-date.test.mjs
git commit -m "feat: дата документа с учётом переноса выходного на пятницу"
```

---

## Task 3: Подбор договора контрагента

**Files:**
- Create: `lib/contract-resolver.mjs`
- Test: `lib/contract-resolver.test.mjs`

**Interfaces:**
- Consumes: `ODataClient` из Task 1
- Produces: `async resolveContract(odata: ODataClient, { organizationKey, counterpartyKey }): Promise<{ status: "ready", contractKey: string } | { status: "needs-human", reason: string }>`

Константы в этом файле: `ORGANIZATION_KEY = "34ecda62-a025-11ea-9c37-00155d2c2c02"` (экспортировать, пригодится `order-writer.mjs`), `CONTRACT_KIND = "СПокупателем"`.

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveContract } from "./contract-resolver.mjs";

test("находит договор по составному ключу регистра", async () => {
  const odata = {
    getByKey: async (entitySet, keyExpr) => {
      assert.equal(entitySet, "InformationRegister_ОсновныеДоговорыКонтрагента");
      assert.match(keyExpr, /ВидДоговора='СПокупателем'/);
      return { Договор_Key: "contract-guid" };
    },
  };
  const r = await resolveContract(odata, { organizationKey: "org-guid", counterpartyKey: "cp-guid" });
  assert.deepEqual(r, { status: "ready", contractKey: "contract-guid" });
});

test("пустой Договор_Key -> needs-human", async () => {
  const odata = { getByKey: async () => ({ Договор_Key: "00000000-0000-0000-0000-000000000000" }) };
  const r = await resolveContract(odata, { organizationKey: "org-guid", counterpartyKey: "cp-guid" });
  assert.equal(r.status, "needs-human");
});

test("регистр без записи (клиент бросает Error) -> needs-human", async () => {
  const odata = { getByKey: async () => { throw new Error("не найдено"); } };
  const r = await resolveContract(odata, { organizationKey: "org-guid", counterpartyKey: "cp-guid" });
  assert.equal(r.status, "needs-human");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/contract-resolver.test.mjs`
Expected: FAIL — `contract-resolver.mjs` не существует

- [ ] **Step 3: Implement `resolveContract` in `lib/contract-resolver.mjs`**

Собрать `keyExpr` = `` `Организация_Key=guid'${organizationKey}',Контрагент_Key=guid'${counterpartyKey}',ВидДоговора='${CONTRACT_KIND}'` ``, вызвать `odata.getByKey("InformationRegister_ОсновныеДоговорыКонтрагента", keyExpr)` в `try/catch`. При ошибке или `Договор_Key === "00000000-0000-0000-0000-000000000000"` → `needs-human` с понятной причиной, иначе `{ status: "ready", contractKey: result.Договор_Key }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/contract-resolver.test.mjs`
Expected: PASS (3/3)

- [ ] **Step 5: Commit**

```bash
git add lib/contract-resolver.mjs lib/contract-resolver.test.mjs
git commit -m "feat: подбор договора контрагента по умолчанию"
```

---

## Task 4: Перевод decode-спецификации в имена атрибутов номенклатуры

**Files:**
- Create: `lib/nomenclature-attributes.mjs`
- Test: `lib/nomenclature-attributes.test.mjs`

**Interfaces:**
- Produces: `buildNomenclatureAttributes(spec: object): { status: "ready", attributes: { Модель, Система, Толщина, Материал, ЦветНаружный, ЦветВнутренний, СтруктураСтекла, INOX, ЦветНарВнутр } } | { status: "needs-human", reason: string }`

Чистая функция, без сети. `spec` — ровно то, что возвращает `decodeCode()` (`lib/configurator.mjs`) в поле `.spec`.

**Важное предостережение (зафиксировать как комментарий в коде и помнить при реализации):** соответствие `spec.color.outside.colour_name` / `spec.color.inside.colour_name` → точные строки `Description` в справочниках 1С НЕ проверено сквозным вызовом `decodeCode()` на реальном заказе — только обратным сопоставлением с данными 1C. Таблица `SYSTEM_NAMES` ниже содержит единственное подтверждённое соответствие; реальная сквозная проверка — в Task 9.

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNomenclatureAttributes } from "./nomenclature-attributes.mjs";

function fakeSpec({ constructionType = "vstavna", thickness = "48" } = {}) {
  return {
    model: { title: "V31" },
    construction: { construction_thikness: [{ construction_thikness: thickness }], construction_type: constructionType },
    color: { outside: { title: "HPL ", colour_name: "Чёрний " }, inside: { title: "PVC", colour_name: "ПВХ" } },
    glass: { title: "Солар срібло" },
    inox: { title: "Накладная, двусторонняя" },
  };
}

test("собирает все 9 атрибутов из decode-спецификации", () => {
  const r = buildNomenclatureAttributes(fakeSpec());
  assert.equal(r.status, "ready");
  assert.deepEqual(r.attributes, {
    Модель: "V31",
    Система: "Вставна",
    Толщина: "48 мм",
    Материал: "HPL/PVC",
    ЦветНаружный: "Чёрний",
    ЦветВнутренний: "ПВХ",
    СтруктураСтекла: "Солар срібло",
    INOX: "Накладная, двусторонняя",
    ЦветНарВнутр: "Чёрний/ПВХ",
  });
});

test("неизвестный construction_type -> needs-human", () => {
  const r = buildNomenclatureAttributes(fakeSpec({ constructionType: "неизвестный-тип" }));
  assert.equal(r.status, "needs-human");
  assert.match(r.reason, /constructionType|конструкции/i);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/nomenclature-attributes.test.mjs`
Expected: FAIL — `nomenclature-attributes.mjs` не существует

- [ ] **Step 3: Implement `buildNomenclatureAttributes(spec)` in `lib/nomenclature-attributes.mjs`**

```js
const SYSTEM_NAMES = { vstavna: "Вставна" };
```

Если `SYSTEM_NAMES[spec.construction.construction_type]` не определено → `needs-human`. Иначе собрать объект `attributes` по формулам из `Spec`/примера теста: `Толщина` = `` `${spec.construction.construction_thikness[0].construction_thikness} мм` ``, `Материал` = `` `${outside.title.trim()}/${inside.title.trim()}` ``, цвета и ЦветНарВнутр — из `colour_name.trim()` с тем же разделителем `/`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/nomenclature-attributes.test.mjs`
Expected: PASS (2/2)

- [ ] **Step 5: Commit**

```bash
git add lib/nomenclature-attributes.mjs lib/nomenclature-attributes.test.mjs
git commit -m "feat: перевод decode-спецификации в имена атрибутов номенклатуры 1С"
```

---

## Task 5: Генерация Артикула и Наименования

**Files:**
- Create: `lib/nomenclature-format.mjs`
- Test: `lib/nomenclature-format.test.mjs`

**Interfaces:**
- Produces:
  - `buildArticle({ modelCode, thicknessCode, materialCode, colorOutsideCode, colorInsideCode, glassFullName, inoxCode }): string`
  - `buildNomenclatureName({ model, material }): string`

Обе функции — чистые строковые форматтеры. Входы — уже РАЗРЕШЁННЫЕ коды (из справочников `Catalog_ИНТ_*`/`ПолноеНаименование`), не имена. Разрешение кодов — задача Task 6.

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildArticle, buildNomenclatureName } from "./nomenclature-format.mjs";

test("buildArticle склеивает 7 кодов в формате XXXX.XXXX.XXX (реальный пример V31)", () => {
  const article = buildArticle({
    modelCode: "EJ", thicknessCode: "B", materialCode: "2",
    colorOutsideCode: "AN", colorInsideCode: "AA",
    glassFullName: "AM", inoxCode: "3",
  });
  assert.equal(article, "EJB2.ANAA.AM3");
});

test("buildNomenclatureName добавляет 'алюмінієва' для материала ALU/*", () => {
  assert.equal(buildNomenclatureName({ model: "L00", material: "ALU/ALU" }), "Дверна панель алюмінієва, модель L00");
});

test("buildNomenclatureName без алюминия", () => {
  assert.equal(buildNomenclatureName({ model: "V31", material: "HPL/PVC" }), "Дверна панель, модель V31");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/nomenclature-format.test.mjs`
Expected: FAIL — `nomenclature-format.mjs` не существует

- [ ] **Step 3: Implement both functions in `lib/nomenclature-format.mjs`**

`buildArticle`: `` `${modelCode}${thicknessCode}${materialCode}.${colorOutsideCode}${colorInsideCode}.${glassFullName}${inoxCode}` ``. `buildNomenclatureName`: `"Дверна панель" + (material.startsWith("ALU") ? " алюмінієва" : "") + ", модель " + model`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/nomenclature-format.test.mjs`
Expected: PASS (3/3)

- [ ] **Step 5: Commit**

```bash
git add lib/nomenclature-format.mjs lib/nomenclature-format.test.mjs
git commit -m "feat: формулы Артикула и Наименования номенклатуры (подтверждены Владимиром)"
```

---

## Task 6: Разрешение имён атрибутов в GUID/коды 1С

**Files:**
- Create: `lib/nomenclature-codes.mjs`
- Test: `lib/nomenclature-codes.test.mjs`

**Interfaces:**
- Consumes: `ODataClient` из Task 1
- Produces:
  - `PROPERTY_OWNERS: { Модель, Система, Толщина, Материал, ЦветНаружный, ЦветВнутренний, СтруктураСтекла, INOX, ЦветНарВнутр }` — объект-константа с `Свойство_Key` GUID каждого типа (экспортировать, нужен Task 7).
  - `ARTICLE_CATALOGS: { Модель: "Catalog_ИНТ_Модель", Толщина: "Catalog_ИНТ_Толщина", Материал: "Catalog_ИНТ_Материал", ЦветНаружный: "Catalog_ИНТ_ЦветНаружный", ЦветВнутренний: "Catalog_ИНТ_ЦветВнутренний", INOX: "Catalog_ИНТ_INOX" }` (без Системы и СтруктурыСтекла — не участвуют в этой таблице).
  - `async findValueGuid(odata: ODataClient, ownerKey: string, name: string): Promise<string | null>`
  - `async findArticleFragment(odata: ODataClient, catalogName: string, valueGuid: string): Promise<string | null>`
  - `async getValueFullName(odata: ODataClient, valueGuid: string): Promise<string>`

Точные значения `PROPERTY_OWNERS` (подтверждены на реальных данных, см. `docs/1c-order-business-rules.md`):
```js
export const PROPERTY_OWNERS = {
  Модель: "c438fe81-d09b-11ea-9c38-00155d2c2c02",
  Система: "e77c8815-d09b-11ea-9c38-00155d2c2c02",
  Толщина: "02dbbd9a-d09c-11ea-9c38-00155d2c2c02",
  Материал: "325810d6-d09c-11ea-9c38-00155d2c2c02",
  ЦветНаружный: "4c922104-d09c-11ea-9c38-00155d2c2c02",
  ЦветВнутренний: "64e673e0-d09c-11ea-9c38-00155d2c2c02",
  СтруктураСтекла: "8dacf34d-d09c-11ea-9c38-00155d2c2c02",
  INOX: "cd10d7b8-d09c-11ea-9c38-00155d2c2c02",
  ЦветНарВнутр: "32b77762-2b52-11ec-9725-00155db7d90e",
};
```

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { findValueGuid, findArticleFragment, getValueFullName, PROPERTY_OWNERS } from "./nomenclature-codes.mjs";

test("findValueGuid ищет среди всех значений свойства по точному имени", async () => {
  const odata = {
    getAll: async (entitySet, { select }) => {
      assert.equal(entitySet, "Catalog_ЗначенияСвойствОбъектов");
      return [{ Ref_Key: "guid-1", Description: "Чёрний", Owner_Key: PROPERTY_OWNERS.ЦветНаружный }];
    },
  };
  const guid = await findValueGuid(odata, PROPERTY_OWNERS.ЦветНаружный, "Чёрний");
  assert.equal(guid, "guid-1");
});

test("findValueGuid возвращает null, если имя не найдено (устаревший цвет без мэппинга)", async () => {
  const odata = { getAll: async () => [{ Ref_Key: "guid-1", Description: "Другой цвет" }] };
  const guid = await findValueGuid(odata, PROPERTY_OWNERS.ЦветНаружный, "Чорно-коричневий мат");
  assert.equal(guid, null);
});

test("findArticleFragment ищет ВАртикуле по ЗначениеСвойства_Key", async () => {
  const odata = {
    getAll: async (entitySet) => {
      assert.equal(entitySet, "Catalog_ИНТ_Модель");
      return [{ ВАртикуле: "EJ", ЗначениеСвойства_Key: "model-guid" }];
    },
  };
  const code = await findArticleFragment(odata, "Catalog_ИНТ_Модель", "model-guid");
  assert.equal(code, "EJ");
});

test("findArticleFragment возвращает null, если GUID не связан ни с одной строкой справочника", async () => {
  const odata = { getAll: async () => [{ ВАртикуле: "EJ", ЗначениеСвойства_Key: "other-guid" }] };
  const code = await findArticleFragment(odata, "Catalog_ИНТ_Модель", "model-guid");
  assert.equal(code, null);
});

test("getValueFullName возвращает ПолноеНаименование значения по ключу", async () => {
  const odata = { getByKey: async (entitySet, keyExpr) => {
    assert.equal(entitySet, "Catalog_ЗначенияСвойствОбъектов");
    assert.match(keyExpr, /guid'glass-guid'/);
    return { ПолноеНаименование: "AM" };
  } };
  const name = await getValueFullName(odata, "glass-guid");
  assert.equal(name, "AM");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/nomenclature-codes.test.mjs`
Expected: FAIL — `nomenclature-codes.mjs` не существует

- [ ] **Step 3: Implement all four exports in `lib/nomenclature-codes.mjs`**

`findValueGuid`: `odata.getAll("Catalog_ЗначенияСвойствОбъектов", { select: "Ref_Key,Description,Owner_Key", top: 500 })`, найти строку с `Owner_Key === ownerKey && Description.trim() === name.trim()`, вернуть её `Ref_Key` или `null`. `findArticleFragment`: `odata.getAll(catalogName, { select: "ВАртикуле,ЗначениеСвойства_Key", top: 500 })`, найти строку с `ЗначениеСвойства_Key === valueGuid`, вернуть `ВАртикуле` или `null`. `getValueFullName`: `odata.getByKey("Catalog_ЗначенияСвойствОбъектов", `guid'${valueGuid}'`)`, вернуть `.ПолноеНаименование`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/nomenclature-codes.test.mjs`
Expected: PASS (5/5)

- [ ] **Step 5: Commit**

```bash
git add lib/nomenclature-codes.mjs lib/nomenclature-codes.test.mjs
git commit -m "feat: разрешение имён атрибутов номенклатуры в GUID и коды артикула"
```

---

## Task 7: Подбор-или-создание номенклатуры и характеристики

**Files:**
- Create: `lib/nomenclature-resolver.mjs`
- Test: `lib/nomenclature-resolver.test.mjs`

**Interfaces:**
- Consumes: `ODataClient` (Task 1), `buildNomenclatureAttributes` (Task 4), `buildArticle`/`buildNomenclatureName` (Task 5), `findValueGuid`/`findArticleFragment`/`getValueFullName`/`PROPERTY_OWNERS`/`ARTICLE_CATALOGS` (Task 6)
- Produces: `async resolveNomenclature(odata: ODataClient, { spec, widthMm, heightMm, dryRun = true }): Promise<{ status: "ready", nomenclatureKey: string, characteristicKey: string, isNew: boolean } | { status: "needs-human", reason: string }>`

**Логика (пошагово, без кода — решения ниже обязательны, реализация тела на реализующем):**
1. `buildNomenclatureAttributes(spec)` — если `needs-human`, вернуть как есть.
2. Для каждого из 9 имён атрибутов вызвать `findValueGuid` с соответствующим `PROPERTY_OWNERS[...]`. Если хоть одно вернуло `null` → `needs-human` с именем атрибута и значением, которое не нашлось.
3. Для 6 атрибутов из `ARTICLE_CATALOGS` (Модель/Толщина/Материал/ЦветНаружный/ЦветВнутренний/INOX) вызвать `findArticleFragment`. Для СтруктурыСтекла — `getValueFullName`. Если хоть один фрагмент `null`/пустой → `needs-human`.
4. `buildArticle(...)` и `buildNomenclatureName(...)` из уже разрешённых кодов.
5. **Поиск существующей номенклатуры:** `odata.getAll("Catalog_Номенклатура", { select: "Ref_Key,ДополнительныеРеквизиты", filter: `` `substringof('модель ${attributes.Модель}',Description)` ``, top: 500 })` — да, `substringof` на `Description` работает (подтверждено на практике, см. Global Constraints), поэтому `ODataClient.getAll` из Task 1 должен поддерживать опцию `filter`, передаваемую как `$filter=...` без изменений (добавить этот параметр в Task 1, если не предусмотрен — обновить `getAll` там перед использованием здесь). Среди кандидатов найти строку, где все 9 `ДополнительныеРеквизиты.Значение` совпадают с 9 разрешёнными GUID из шага 2. Если нашли — `nomenclatureKey` = её `Ref_Key`, `isNew = false`. Если нет — переходим к созданию (шаг 6).
6. **Создание новой номенклатуры** (только если `dryRun === false`; при `dryRun === true` — вернуть `{ status: "ready", nomenclatureKey: null, characteristicKey: null, isNew: true, pending: true }`, не ходить в сеть на запись): `odata.create("Catalog_Номенклатура", { Description: name, Артикул: article, ДополнительныеРеквизиты: [9 строк { Свойство_Key, Значение, Значение_Type: "StandardODATA.Catalog_ЗначенияСвойствОбъектов" }] })`.
7. **Характеристика:** если номенклатура новая (`isNew`) — характеристик точно нет, перейти к созданию. Если номенклатура существующая — попробовать `odata.getAll("Catalog_ХарактеристикиНоменклатуры", { filter: `` `Owner_Key eq guid'${nomenclatureKey}'` ``, top: 500 })` в `try/catch`; если OData вернул ошибку на этом фильтре (как у других сущностей, см. Global Constraints) — вместо full-table scan вернуть `needs-human` ("найдена одинаковая номенклатура, но фильтр по характеристикам недоступен — нужна ручная проверка"). Если фильтр сработал — искать среди результатов строку с доп.реквизитами Длина=`widthMm`/Ширина=`heightMm` (или наоборот — не придумывать, какая сторона Длина/Ширина без доп.проверки реальных данных; руководствоваться примером `docs/1c-order-business-rules.md`, где Description = `"${bigger}*${smaller}"`). Если нашли — `characteristicKey` = её `Ref_Key`. Если нет — создать новую (`dryRun`-гейт как в шаге 6).
8. Вернуть `{ status: "ready", nomenclatureKey, characteristicKey, isNew }`.

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveNomenclature } from "./nomenclature-resolver.mjs";

const SPEC = {
  model: { title: "V31" },
  construction: { construction_thikness: [{ construction_thikness: "48" }], construction_type: "vstavna" },
  color: { outside: { title: "HPL ", colour_name: "Чёрний" }, inside: { title: "PVC", colour_name: "ПВХ" } },
  glass: { title: "Солар срібло" },
  inox: { title: "Накладная, двусторонняя" },
};

test("находит существующую идентичную номенклатуру — не создаёт новую", async () => {
  const odata = {
    getAll: async (entitySet) => {
      if (entitySet === "Catalog_ЗначенияСвойствОбъектов") return [/* строка на каждый атрибут с правильным Owner_Key/Description, см. фикстуру ниже */];
      if (entitySet === "Catalog_ИНТ_Модель") return [{ ВАртикуле: "EJ", ЗначениеСвойства_Key: "v-model" }];
      // ... аналогично для остальных ИНТ_-справочников
      if (entitySet === "Catalog_Номенклатура") return [{ Ref_Key: "existing-guid", ДополнительныеРеквизиты: [/* все 9 совпадают */] }];
      if (entitySet === "Catalog_ХарактеристикиНоменклатуры") return [{ Ref_Key: "char-guid", ДополнительныеРеквизиты: [/* Длина/Ширина совпадают */] }];
      return [];
    },
    getByKey: async () => ({ ПолноеНаименование: "AM" }),
  };
  const r = await resolveNomenclature(odata, { spec: SPEC, widthMm: 900, heightMm: 2100, dryRun: true });
  assert.deepEqual(r, { status: "ready", nomenclatureKey: "existing-guid", characteristicKey: "char-guid", isNew: false });
});

test("атрибут не находит GUID в справочнике значений -> needs-human", async () => {
  const odata = { getAll: async () => [], getByKey: async () => ({ ПолноеНаименование: "" }) };
  const r = await resolveNomenclature(odata, { spec: SPEC, widthMm: 900, heightMm: 2100, dryRun: true });
  assert.equal(r.status, "needs-human");
});
```

Примечание реализующему: тестовую фикстуру первого теста нужно построить аккуратно (9 записей `Catalog_ЗначенияСвойствОбъектов` с правильными `Owner_Key`/`Description`, соответствующие записи в каждом `Catalog_ИНТ_*`) — заложить на это отдельный шаг при реализации, фикстура большая, но механически выводится из `PROPERTY_OWNERS` и описанной логики.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/nomenclature-resolver.test.mjs`
Expected: FAIL — `nomenclature-resolver.mjs` не существует

- [ ] **Step 3: Implement `resolveNomenclature` in `lib/nomenclature-resolver.mjs`** по логике из 8 пунктов выше.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/nomenclature-resolver.test.mjs`
Expected: PASS (2/2)

- [ ] **Step 5: Commit**

```bash
git add lib/nomenclature-resolver.mjs lib/nomenclature-resolver.test.mjs
git commit -m "feat: подбор-или-создание номенклатуры и характеристики под заказ"
```

---

## Task 8: Оркестратор записи заказа

**Files:**
- Create: `lib/order-writer.mjs`
- Test: `lib/order-writer.test.mjs`

**Interfaces:**
- Consumes: `resolveOrderDate` (Task 2), `resolveContract`/`ORGANIZATION_KEY` (Task 3), `resolveNomenclature` (Task 7), `ODataClient` (Task 1)
- Produces: `async writeOrder(odata: ODataClient, { counterpartyKey, receivedAtIso, items, dryRun = true }): Promise<{ status: "ready", payload: object, documentKey: string | null } | { status: "needs-human", reasons: string[] }>` где `items: { spec: object, widthMm: number, heightMm: number }[]`.

Константа `BUSINESS_OPERATION_KEY = "1290c074-a0ad-11ea-9c37-00155d2c2c02"`, `OPERATION_KIND = "ЗаказНаПродажу"`.

**Логика:**
1. `resolveOrderDate(receivedAtIso)` — всегда успешна.
2. `resolveContract(odata, { organizationKey: ORGANIZATION_KEY, counterpartyKey })` — если `needs-human`, собрать причину, НО продолжить резолвить все `items` (чтобы отчёт показывал все проблемы разом, не только первую).
3. Для каждого `item` вызвать `resolveNomenclature(odata, { spec: item.spec, widthMm: item.widthMm, heightMm: item.heightMm, dryRun })`.
4. Если договор ИЛИ хоть один `item` вернули `needs-human` — вернуть `{ status: "needs-human", reasons: [...все причины...] }`, НЕ строить и не отправлять документ.
5. Если все готовы — собрать `payload`: `{ Организация_Key: ORGANIZATION_KEY, Контрагент_Key: counterpartyKey, ХозяйственнаяОперация_Key: BUSINESS_OPERATION_KEY, ВидОперации: OPERATION_KIND, Договор_Key: contractKey, Date: resolveOrderDate(...), Posted: false, Запасы: items.map(...) }`, где каждая строка `Запасы`: `{ Номенклатура: nomenclatureKey, Номенклатура_Type: "StandardODATA.Catalog_Номенклатура", Характеристика_Key: characteristicKey, Количество: 1 }`.
6. Если `dryRun === true` — вернуть `{ status: "ready", payload, documentKey: null }`, не вызывать `odata.create`.
7. Если `dryRun === false` — `odata.create("Document_ЗаказПокупателя", payload)`, вернуть `{ status: "ready", payload, documentKey: result.Ref_Key }`.

- [ ] **Step 1: Write the failing test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeOrder } from "./order-writer.mjs";

test("dryRun по умолчанию — не вызывает odata.create", async () => {
  let createCalled = false;
  const odata = {
    getByKey: async () => ({ Договор_Key: "contract-guid" }),
    getAll: async () => [],
    create: async () => { createCalled = true; return { Ref_Key: "x" }; },
  };
  const r = await writeOrder(odata, {
    counterpartyKey: "cp-guid",
    receivedAtIso: "2026-12-08T10:00:00.000Z",
    items: [], // пустой список позиций допустим для проверки dry-run ветки без сборки номенклатуры
  });
  assert.equal(r.status, "ready");
  assert.equal(createCalled, false);
  assert.equal(r.documentKey, null);
});

test("needs-human от договора не мешает собрать needs-human от всех позиций разом", async () => {
  const odata = {
    getByKey: async () => { throw new Error("нет договора"); },
    getAll: async () => [],
  };
  const r = await writeOrder(odata, {
    counterpartyKey: "cp-guid",
    receivedAtIso: "2026-12-08T10:00:00.000Z",
    items: [{ spec: {}, widthMm: 900, heightMm: 2100 }],
  });
  assert.equal(r.status, "needs-human");
  assert.ok(r.reasons.length >= 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test lib/order-writer.test.mjs`
Expected: FAIL — `order-writer.mjs` не существует

- [ ] **Step 3: Implement `writeOrder` in `lib/order-writer.mjs`** по логике из 7 пунктов выше.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test lib/order-writer.test.mjs`
Expected: PASS (2/2)

- [ ] **Step 5: Commit**

```bash
git add lib/order-writer.mjs lib/order-writer.test.mjs
git commit -m "feat: оркестратор записи заказа в 1С (дата+договор+номенклатура, dry-run по умолчанию)"
```

---

## Task 9: Сквозная проверка на реальных данных (вручную)

**Files:** нет новых файлов — только ручной прогон и фиксация результата в `docs/1c-order-business-rules.md`.

- [ ] **Step 1: Проверить гипотезу Task 4 на реальном заказе**

Взять реальный заказ 1003903 (модель V31, Артикул `EJB2.ANAA.AM3`, см. `docs/1c-order-business-rules.md`) — найти в почтовом ящике письмо начала декабря 2026 с этим заказом, достать код через `extractCodeFromFilename`, вызвать живой `decodeCode(code)`, прогнать результат через `buildNomenclatureAttributes`. Сравнить `attributes` с уже известными 9 значениями этой карточки в 1С. **Если хоть одно не совпадает — это значит гипотеза Task 4 про `colour_name`/`title` поля неверна для какого-то атрибута: остановиться, поправить `nomenclature-attributes.mjs` и его тест, перепройти Task 4 заново, прежде чем продолжать.**

- [ ] **Step 2: dry-run на живом OData**

Создать `createODataClient` с реальными `ODATA_BASE_URL`/`ODATA_USER`/`ODATA_PASS` из `process.env` (тестовая база `Masko_UNF_test`), вызвать `writeOrder` с `dryRun: true` на этом же заказе и на одном известном контрагенте (`89a5ff43-40d4-11ee-9730-00155db7d90e`, у него ровно один договор). Проверить, что `payload` выглядит правдоподобно (сверить вручную с `docs/1c-order-business-rules.md`).

- [ ] **Step 3: один реальный тестовый POST, затем пометить на удаление**

Повторить с `dryRun: false`. Проверить `documentKey` появился, открыть документ в вебклиенте/через OData GET. Затем `odata.patchByKey("Document_ЗаказПокупателя", `guid'${documentKey}'`, { DeletionMark: true })` — как делали раньше с ручными тестовыми POST.

- [ ] **Step 4: Зафиксировать результат**

Дописать в `docs/1c-order-business-rules.md` раздел "Сквозная проверка order-writer" с результатом (совпало/не совпало, что поправили).

- [ ] **Step 5: Commit**

```bash
git add docs/1c-order-business-rules.md
git commit -m "docs: сквозная проверка order-writer на реальном заказе"
```

---

## Self-Review

1. **Spec coverage:** дата (Task 2), договор (Task 3), перевод decode→имена (Task 4), формулы Артикула/Наименования (Task 5), разрешение имён→GUID/коды (Task 6), подбор-или-создание номенклатуры/характеристики (Task 7), сборка документа с dry-run (Task 8), сквозная проверка на реальных данных (Task 9) — все разделы `docs/1c-order-business-rules.md` закрыты. Email→Контрагент сознательно не входит (явный Global Constraint, нерешённая задача).
2. **Step scan:** каждый шаг даёт точную сигнатуру/тестовое значение; тело прописано только там, где алгоритм не выводится однозначно из сигнатуры и теста (Task 7 — самая сложная логика, расписана по пунктам явно, а не оставлена "реализуй сам").
3. **Type consistency:** все resolver-функции возвращают единый дискриминант `{status: "ready"|"needs-human", ...}`, как уже принято в `parse-orders.mjs`/`processAttachment`. `odata`-клиент везде первым параметром, как `fetchImpl` в `decodeCode`. `ARTICLE_CATALOGS`/`PROPERTY_OWNERS` из Task 6 используются в Task 7 без переименования.
4. **Review Focus:** все 5 пунктов покрыты — непромэтченное имя атрибута (Task 6, тест "возвращает null"; Task 7, тест "needs-human"), несколько позиций с needs-human (Task 8, тест "needs-human от договора... разом" — расширить при реализации на случай двух items), оба выходных дня (Task 2, 2 теста), неизвестный construction_type (Task 4, тест), dryRun по умолчанию true везде (Task 7 шаг 6, Task 8 шаг 6, тест в Task 8 явно проверяет `createCalled === false`).
5. **Proportion:** план — сигнатуры, тестовые ожидания и пошаговая логика текстом там, где от неё зависит корректность (особенно Task 7); код реализации не выписан целиком ни в одной задаче.
