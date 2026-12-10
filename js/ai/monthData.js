// Carrega os dados do mês e monta o resumo enviado ao Gemini (financialSummary.js).
import { getActiveSpace } from '../core/bootstrap.js';
import { todayISODate, monthRange } from '../utils/dates.js';
import { listTransactions, ensureOccurrencesThrough } from '../services/transactionRepository.js';
import { listCategories } from '../services/categoryRepository.js';
import { listBudgets } from '../services/budgetRepository.js';
import { listAccounts } from '../services/accountRepository.js';
import { listInvoices } from '../services/invoiceRepository.js';
import { buildFinancialSummary } from './financialSummary.js';

export async function loadMonthSummary(month) {
  const space = await getActiveSpace();
  if (!space) return null;
  await ensureOccurrencesThrough(space.id, monthRange(month).endDate);
  const [transactions, categories, budgets, accounts, invoices] = await Promise.all([
    listTransactions(space.id),
    listCategories(space.id),
    listBudgets(space.id),
    listAccounts(space.id),
    listInvoices(space.id),
  ]);
  return buildFinancialSummary({ month, today: todayISODate(), transactions, categories, budgets, accounts, invoices });
}

export function monthLabel(month, locale) {
  const [year, number] = month.split('-').map(Number);
  const name = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(Date.UTC(year, number - 1, 1)));
  return name.charAt(0).toUpperCase() + name.slice(1);
}
