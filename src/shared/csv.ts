/**
 * A spreadsheet must never read a value as a formula: a text starting with =, +, -, @ or a
 * control character gets a leading apostrophe (OWASP CSV injection).
 */
function neutralCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** A CSV cell between quotes, never read as a formula: every exported file uses this one. */
export function csvCell(value: string): string {
  return `"${neutralCell(value).replace(/"/g, '""')}"`;
}
