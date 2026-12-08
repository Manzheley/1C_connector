const CODE_LENGTH = 18;

export function extractCodeFromFilename(filename) {
  const match = /^MACKO_(.+)\.pdf$/i.exec(filename);
  if (!match) return null;

  const code = match[1].replace(/[._-]/g, "");
  if (!/^[A-Za-z0-9]+$/.test(code) || code.length !== CODE_LENGTH) return null;

  return code;
}
