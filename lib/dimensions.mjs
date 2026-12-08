import pdfParse from "pdf-parse";

const MIN_DOOR_MM = 300;
const MAX_DOOR_MM = 3000;

// Формат спецификации MACKO: "Ш 1000 ммВ 2100 мм" (метки Ш/В, pdf-parse склеивает строки без пробела)
const LABELED_PATTERN = /Ш\s*(\d{3,4})\s*мм\s*В\s*(\d{3,4})\s*мм/i;
// Разговорный формат: "900 x 2200" — но только рядом со словом "розмір"/"габарит",
// иначе это может быть что угодно другое (артикул, номер накладной) в похожем диапазоне чисел
const X_PATTERN = /(?:розмір|габарит)\S*[^\d]{0,20}(\d{3,4})\s*[xхХX×]\s*(\d{3,4})/i;

export function extractDimensionsFromText(text) {
  const match = LABELED_PATTERN.exec(text) || X_PATTERN.exec(text);
  if (!match) return null;

  const widthMm = Number(match[1]);
  const heightMm = Number(match[2]);

  if (
    widthMm < MIN_DOOR_MM ||
    widthMm > MAX_DOOR_MM ||
    heightMm < MIN_DOOR_MM ||
    heightMm > MAX_DOOR_MM
  ) {
    return null;
  }

  return { widthMm, heightMm };
}

export async function extractPdfInfo(buffer) {
  const data = await pdfParse(buffer);
  return { text: data.text, dimensions: extractDimensionsFromText(data.text) };
}
