import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDashboardMetrics,
  computeMonthlyRollup,
  createStarterState,
  generateOccurrences,
  getEffectiveMonthContext,
} from '../src/shared/cashflow.js';

test('clamps monthly dueDay 31 to end of February in leap and non-leap years', () => {
  const items = [
    { id: 'cc-eom', name: 'EOM Card', type: 'expense', category: 'credit_card', amount: 500, frequency: 'monthly', dueDay: 31, active: true },
  ];

  const nonLeap = generateOccurrences(items, '2026-02-01', '2026-02-28');
  assert.deepEqual(nonLeap.map((o) => o.date), ['2026-02-28']);

  const leap = generateOccurrences(items, '2024-02-01', '2024-02-29');
  assert.deepEqual(leap.map((o) => o.date), ['2024-02-29']);
});

test('computes required checking fund and timing shortfall around 11th and 15th credit cards', () => {
  const state = {
    checkingBalance: 2500,
    safetyBuffer: 500,
    items: [
      { id: 'cc11', name: 'Credit Card 11th', type: 'expense', category: 'credit_card', amount: 1000, frequency: 'monthly', dueDay: 11, active: true, paidOccurrences: [] },
      { id: 'cc15', name: 'Credit Card 15th', type: 'expense', category: 'credit_card', amount: 2000, frequency: 'monthly', dueDay: 15, active: true, paidOccurrences: [] },
      { id: 'hoa', name: 'HOA', type: 'expense', category: 'hoa', amount: 200, frequency: 'monthly', dueDay: 18, active: true, paidOccurrences: [] },
      { id: 'pay20', name: 'Paycheck', type: 'income', category: 'income', amount: 3000, frequency: 'monthly', dueDay: 20, active: true, paidOccurrences: [] },
    ],
  };

  // Reference date Dec 4 -> rest_of_month (Dec 4..Dec 31)
  const metrics = computeDashboardMetrics(state, '2026-12-04', 'rest_of_month');

  assert.equal(metrics.unpaidExpensesTotal, 3200);
  assert.equal(metrics.requiredCheckingFund, 3700); // 3200 + 500 buffer
  assert.equal(metrics.billsOnlyShortfall, 1200); // 3700 - 2500

  // Even though paycheck on Dec 20 brings balance back up, Dec 18 dips to 2500 - 1000 - 2000 - 200 = -700
  assert.equal(metrics.lowestWithIncome.balance, -700);
  assert.equal(metrics.lowestWithIncome.date, '2026-12-18');
  assert.equal(metrics.timingShortfallWithIncome, 1200); // 500 buffer - (-700)
  assert.equal(metrics.endingBalanceWithIncome, 2300); // -700 + 3000
});

test('marking occurrence paid reduces required checking fund and excludes it from remaining due', () => {
  const state = {
    checkingBalance: 3500,
    safetyBuffer: 500,
    items: [
      { id: 'cc11', name: 'CC 11th', type: 'expense', category: 'credit_card', amount: 1000, frequency: 'monthly', dueDay: 11, active: true, paidOccurrences: ['2026-12-11'] },
      { id: 'cc15', name: 'CC 15th', type: 'expense', category: 'credit_card', amount: 2000, frequency: 'monthly', dueDay: 15, active: true, paidOccurrences: [] },
    ],
  };

  const metrics = computeDashboardMetrics(state, '2026-12-04', 'rest_of_month');
  assert.equal(metrics.paidExpensesTotal, 1000);
  assert.equal(metrics.unpaidExpensesTotal, 2000);
  assert.equal(metrics.requiredCheckingFund, 2500);
  assert.equal(metrics.billsOnlyShortfall, 0);
  assert.equal(metrics.billsOnlySurplus, 1000);
});

test('supports biweekly, quarterly, annual, and one_time occurrences', () => {
  const items = [
    { id: 'bw', name: 'Biweekly Pay', type: 'income', category: 'income', amount: 1500, frequency: 'biweekly', anchorDate: '2026-12-04', active: true },
    { id: 'qtr', name: 'Quarterly HOA', type: 'expense', category: 'hoa', amount: 450, frequency: 'quarterly', dueDay: 15, anchorDate: '2026-12-15', active: true },
    { id: 'ann', name: 'Annual Tax', type: 'expense', category: 'home', amount: 3600, frequency: 'annual', dueDay: 20, anchorDate: '2026-12-20', active: true },
    { id: 'one', name: 'One-Time Repair', type: 'expense', category: 'other', amount: 300, frequency: 'one_time', anchorDate: '2026-12-28', active: true },
  ];

  const occs = generateOccurrences(items, '2026-12-01', '2027-01-31');
  const byId = (id) => occs.filter((o) => o.itemId === id).map((o) => o.date);

  assert.deepEqual(byId('bw'), ['2026-12-04', '2026-12-18', '2027-01-01', '2027-01-15', '2027-01-29']);
  assert.deepEqual(byId('qtr'), ['2026-12-15']);
  assert.deepEqual(byId('ann'), ['2026-12-20']);
  assert.deepEqual(byId('one'), ['2026-12-28']);
});

test('full_month mode tracks overdue unpaid expenses prior to referenceDateKey', () => {
  const state = createStarterState('2026-12-04');
  // Home mortgage on Dec 1 and HOA on Dec 5; Dec 1 is unpaid prior to Dec 4
  const metrics = computeDashboardMetrics(state, '2026-12-04', 'full_month');
  assert.equal(metrics.overdueCount, 1);
  assert.equal(metrics.overdueAmount, 2150);
  assert.ok(metrics.categoryBreakdown.some((c) => c.category === 'credit_card' && c.windowUnpaidAmount === 3000));
});

test('monthlyOverrides customize amount, dueDay, and skip for a single month without affecting other months', () => {
  const items = [
    {
      id: 'cc11',
      name: 'Credit Card 11th',
      type: 'expense',
      category: 'credit_card',
      amount: 1000,
      frequency: 'monthly',
      dueDay: 11,
      active: true,
      monthlyOverrides: {
        '2027-01': { amount: 1650, dueDay: 13, notes: 'Holiday statement' },
        '2027-02': { skipped: true },
      },
    },
  ];

  const occs = generateOccurrences(items, '2026-12-01', '2027-03-31');
  assert.deepEqual(
    occs.map((o) => ({ date: o.date, amount: o.amount, isMonthOverride: o.isMonthOverride })),
    [
      { date: '2026-12-11', amount: 1000, isMonthOverride: false },
      { date: '2027-01-13', amount: 1650, isMonthOverride: true },
      { date: '2027-03-11', amount: 1000, isMonthOverride: false },
    ]
  );
});

test('getEffectiveMonthContext and computeMonthlyRollup handle projected carryover and saved monthlySnapshots', () => {
  const state = {
    checkingBalance: 4000,
    safetyBuffer: 500,
    monthlySnapshots: {
      '2027-02': { checkingBalance: 7500, safetyBuffer: 1000 },
    },
    items: [
      {
        id: 'cc11',
        name: 'CC 11th',
        type: 'expense',
        category: 'credit_card',
        amount: 1000,
        frequency: 'monthly',
        dueDay: 11,
        active: true,
        monthlyOverrides: { '2027-01': { amount: 1500 } },
        paidOccurrences: [],
      },
      {
        id: 'pay15',
        name: 'Paycheck',
        type: 'income',
        category: 'income',
        amount: 3000,
        frequency: 'monthly',
        dueDay: 15,
        active: true,
        paidOccurrences: [],
      },
    ],
  };

  // Dec 4..31: 4000 - 1000 + 3000 = 6000 carryover into Jan 2027
  const janCtx = getEffectiveMonthContext(state, '2027-01', '2026-12-04', 'next_30');
  assert.equal(janCtx.isSavedSnapshot, false);
  assert.equal(janCtx.projectedCarryover, 6000);
  assert.equal(janCtx.checkingBalance, 6000);

  // Feb 2027 uses saved monthlySnapshot
  const febCtx = getEffectiveMonthContext(state, '2027-02', '2026-12-04', 'next_30');
  assert.equal(febCtx.isSavedSnapshot, true);
  assert.equal(febCtx.checkingBalance, 7500);
  assert.equal(febCtx.safetyBuffer, 1000);

  const rollup = computeMonthlyRollup(state, '2026-12', 3, '2026-12-04');
  assert.equal(rollup[0].totalExpenses, 1000);
  assert.equal(rollup[1].totalExpenses, 1500);
  assert.equal(rollup[1].customizedCount, 1);
  assert.equal(rollup[2].isSavedSnapshot, true);
  assert.equal(rollup[2].requiredCheckingFund, 2000); // 1000 bill + 1000 buffer
});
