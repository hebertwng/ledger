export function isRequired(value) {
  return value !== undefined && value !== null && String(value).trim().length > 0;
}

export function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

export function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

export function isValidDayOfMonth(value) {
  return Number.isInteger(value) && value >= 1 && value <= 31;
}

// Confere se o dia existe de fato: o V8 aceita "2026-02-30" em Date.parse (vira 2 de março).
export function isValidISODate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
