import test from 'node:test';
import assert from 'node:assert/strict';
import { firstInvoice, installments, summarize } from '../finance.mjs';

const card = { id: 'card', closeDay: 25, dueDay: 5 };
const opening = { amount: 100_000, date: '2026-11-01' };
const purchase = { id: 'purchase', cardId: 'card', type: 'credit', invoice: '2026-12', date: '2026-11-20', parts: 3, amount: 60_001, category: 'Compras' };

test('distribui centavos e respeita o fechamento e a virada do ano', () => {
  assert.equal(firstInvoice('2026-11-20', card), '2026-12');
  assert.equal(firstInvoice('2026-11-26', card), '2027-01');
  assert.deepEqual(installments(purchase).map(item => [item.month, item.amount]), [['2026-12', 20_001], ['2027-01', 20_000], ['2027-02', 20_000]]);
});

test('respeita aportes variáveis e débito de fatura sem lançar a compra duas vezes', () => {
  const entries = [
    { type: 'income', date: '2026-11-05', amount: 405_000, category: 'Salário' },
    { type: 'income', date: '2026-11-07', amount: 187_500, category: 'Aporte ao orçamento' },
    { type: 'expense', date: '2026-11-08', amount: 28_500, category: 'Alimentação' },
    { type: 'bill', date: '2026-11-15', paidDate: '2026-11-15', amount: 140_000, category: 'Moradia' },
    { type: 'bill', date: '2026-11-27', amount: 12_000, category: 'Assinaturas' },
    purchase,
    { type: 'income', date: '2026-12-03', amount: 204_000, category: 'Aporte ao orçamento' },
    { type: 'payment', date: '2026-12-04', amount: 15_000, invoice: '2026-12', cardId: 'card' }
  ];
  const snapshot = { entries, cards: [card], opening };
  const november = summarize(snapshot, '2026-11', '2026-12-07');
  assert.equal(november.income, 592_500);
  assert.equal(november.outflow, 168_500);
  assert.equal(november.balance, 524_000);
  assert.equal(november.balanceSeries[0].amount, opening.amount);
  assert.equal(november.balanceSeries.at(-1).amount, november.balance);
  assert.equal(november.projected, 512_000);
  const december = summarize(snapshot, '2026-12', '2026-12-07');
  assert.equal(december.income, 204_000);
  assert.equal(december.outflow, 15_000);
  assert.equal(december.balance, 713_000);
  assert.equal(december.balanceSeries[0].amount, november.balance);
  assert.equal(december.balanceSeries.at(-1).date, '2026-12-07');
  assert.equal(december.balanceSeries.at(-1).amount, december.balance);
  assert.equal(december.commitments, 17_001);
  assert.equal(december.projected, 695_999);
  assert.deepEqual(december.spending, [['Compras', 20_001]]);
});

test('estorno no crédito reduz a fatura seguinte sem virar entrada de caixa', () => {
  const entries = [purchase, { type: 'refund', cardId: 'card', invoice: '2026-12', category: 'Compras', date: '2026-12-07', amount: 25_000 }];
  const december = summarize({ entries, cards: [card], opening }, '2026-12', '2026-12-08');
  assert.equal(december.income, 0);
  assert.equal(december.invoiceList[0].nextCredit, 4_999);
  assert.equal(december.invoiceList[1].outstanding, 15_001);
});
