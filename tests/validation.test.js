import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidISODate, isValidDayOfMonth, isRequired } from '../js/utils/validation.js';

test('isValidISODate aceita datas reais, inclusive 29/02 em ano bissexto', () => {
  assert.equal(isValidISODate('2026-01-31'), true);
  assert.equal(isValidISODate('2028-02-29'), true);
});

test('isValidISODate recusa dias inexistentes, mês 13 e formatos errados', () => {
  assert.equal(isValidISODate('2026-02-30'), false);
  assert.equal(isValidISODate('2026-02-29'), false);
  assert.equal(isValidISODate('2026-04-31'), false);
  assert.equal(isValidISODate('2026-13-01'), false);
  assert.equal(isValidISODate(''), false);
  assert.equal(isValidISODate('2026-1-01'), false);
  assert.equal(isValidISODate(null), false);
});

test('isValidDayOfMonth e isRequired', () => {
  assert.equal(isValidDayOfMonth(0), false);
  assert.equal(isValidDayOfMonth(31), true);
  assert.equal(isValidDayOfMonth(1.5), false);
  assert.equal(isRequired('   '), false);
  assert.equal(isRequired('a'), true);
});
