import pdfParse from "pdf-parse";

const MIN_DOOR_MM = 300;
const MAX_DOOR_MM = 3000;

export function extractDimensionsFromText(text) {
  const match = /(\d{3,4})\s*[xхХX×]\s*(\d{3,4})/.exec(text);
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
