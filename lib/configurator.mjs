export async function decodeCode(code, fetchImpl = fetch) {
  const url = `https://app.macko.com.ua/api1/decode/?code=${encodeURIComponent(code)}`;
  const res = await fetchImpl(url);

  if (!res.ok) {
    return { ok: false, reason: `HTTP ${res.status}` };
  }

  const spec = await res.json();
  if (!spec.model || !spec.shape) {
    return { ok: false, reason: "пустой/непонятный ответ API" };
  }

  return { ok: true, spec };
}
