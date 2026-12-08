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
