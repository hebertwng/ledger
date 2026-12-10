import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentWeekRange, currentMonthRange, todayISODate } from '../js/utils/dates.js';

test('todayISODate usa a data local, não a de UTC', () => {
  // 9/12 às 22h no horário local: o dia continua sendo 9, em qualquer fuso.
  assert.equal(todayISODate(new Date(2026, 11, 9, 22, 30)), '2026-12-09');
  assert.equal(todayISODate(new Date(2026, 0, 1, 0, 5)), '2026-01-01');
});

test('currentWeekRange retorna de segunda a domingo contendo a data', () => {
  // 2026-01-14 é uma quarta-feira.
  assert.deepEqual(currentWeekRange('2026-01-14'), { startDate: '2026-01-12', endDate: '2026-01-18' });
});

test('currentWeekRange funciona quando a referência já é domingo', () => {
  assert.deepEqual(currentWeekRange('2026-01-18'), { startDate: '2026-01-12', endDate: '2026-01-18' });
});

test('currentMonthRange retorna do primeiro ao último dia do mês', () => {
  assert.deepEqual(currentMonthRange('2026-02-10'), { startDate: '2026-02-01', endDate: '2026-02-28' });
});

test('currentMonthRange lida com mês de 31 dias', () => {
  assert.deepEqual(currentMonthRange('2026-01-10'), { startDate: '2026-01-01', endDate: '2026-01-31' });
});
