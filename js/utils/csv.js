// Geração de CSV simples (sem dependências externas) e disparo do download no browser.
// Texto que começa com = + - @ (ou tab/CR) vira fórmula no Excel/Sheets (ex.: uma descrição
// "=HYPERLINK(...)"). Esses valores ganham um apóstrofo na frente; números como "-12.50" não.
function neutralizeFormula(text) {
  if (/^[=+\-@\t\r]/.test(text) && !/^[+-]?\d+([.,]\d+)?$/.test(text)) return `'${text}`;
  return text;
}

function escapeCsvValue(value) {
  const text = neutralizeFormula(String(value ?? ''));
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildCsv(headers, rows) {
  const lines = [headers.map(escapeCsvValue).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvValue).join(','));
  }
  return lines.join('\r\n');
}

// BOM UTF-8 no início garante que acentos abram corretamente quando o CSV é aberto no Excel.
export function downloadCsv(filename, headers, rows) {
  const csvContent = `﻿${buildCsv(headers, rows)}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
