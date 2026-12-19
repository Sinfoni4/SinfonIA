/**
 * SPE (ADR-003): amounts as printed on Italian documents, from a text layer or an OCR read. Moved
 * unchanged from the excise invoice reader (ART-A2a), which imports it from here.
 */

/**
 * An amount as printed: «2.283,35», «38,82», «1,4360», «-12,50», and the dot of an OCR read
 * («344.14», «1.4360»). A dot followed by exactly three digits, with no comma, is a thousands one.
 * Returns a decimal string with a dot (never a float), or null when the token is not an amount.
 */
export function parseAmount(token: string | null | undefined): string | null {
  if (!token) return null;
  let text = token.trim().replace(/[€\s]/g, '');
  let negative = false;
  if (/^-/.test(text) || /-$/.test(text)) {
    negative = true;
    text = text.replace(/^-|-$/g, '');
  }
  if (!/^[\d.,]+$/.test(text) || !/\d/.test(text)) return null;
  if (text.includes(',')) {
    if (!/^\d{1,3}(\.\d{3})*,\d+$|^\d+,\d+$/.test(text)) return null;
    text = text.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, '');
  } else if (!/^\d+(\.\d+)?$/.test(text)) {
    return null;
  }
  const [int, dec] = text.split('.');
  const clean = `${String(Number(int))}${dec !== undefined ? `.${dec}` : ''}`;
  return negative && Number(clean) !== 0 ? `-${clean}` : clean;
}
