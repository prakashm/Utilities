import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUDGET_CATEGORY_META,
  PREDEFINED_BUDGET_TEMPLATES,
  computeMonthlyBudgetMetrics,
  createDefaultBudgetPlan,
} from '../src/shared/budgets.js';
import { computeDashboardMetrics, computeMonthlyRollup } from '../src/shared/cashflow.js';

test('createDefaultBudgetPlan includes mortgage, utilities, hoa, food, grocery, and gas', () => {
  const plan = createDefaultBudgetPlan();
  const categories = new Set(plan.items.map((i) => i.category));

  for (const required of ['mortgage', 'utilities', 'hoa', 'food', 'grocery', 'gas']) {
    assert.ok(BUDGET_CATEGORY_META[required]);
    assert.ok(categories.has(required), `Missing predefined category: ${required}`);
  }
  assert.equal(plan.items.length, PREDEFINED_BUDGET_TEMPLATES.length);
});

test('computeMonthlyBudgetMetrics tracks per-month planned, actual, remaining, and over-budget status', () => {
  const plan = {
    monthlyIncomeTarget: 6000,
    monthlyIncomeTargets: {
      '2027-01': 6500,
    },
    items: [
      {
        id: 'bud-grocery',
        name: 'Groceries',
        category: 'grocery',
        plannedAmount: 600,
        active: true,
        monthlyData: {
          '2026-12': { actualAmount: 540 }, // 90% -> near
          '2027-01': { plannedAmount: 700, actualAmount: 750 }, // over by 50
        },
      },
      {
        id: 'bud-gas',
        name: 'Gas & Fuel',
        category: 'gas',
        plannedAmount: 200,
        active: true,
        monthlyData: {
          '2026-12': { actualAmount: 100 }, // 50% -> on_track
        },
      },
      {
        id: 'bud-paused',
        name: 'Paused Item',
        category: 'other',
        plannedAmount: 999,
        active: false,
        monthlyData: {},
      },
    ],
  };

  const dec = computeMonthlyBudgetMetrics(plan, '2026-12');
  assert.equal(dec.incomeTarget, 6000);
  assert.equal(dec.totalPlanned, 800);
  assert.equal(dec.totalActual, 640);
  assert.equal(dec.totalRemaining, 160);
  assert.equal(dec.unallocatedIncome, 5200);
  assert.equal(dec.items.find((i) => i.id === 'bud-grocery').status, 'near');
  assert.equal(dec.items.find((i) => i.id === 'bud-gas').status, 'on_track');
  assert.equal(dec.items.find((i) => i.id === 'bud-paused').status, 'paused');

  const jan = computeMonthlyBudgetMetrics(plan, '2027-01');
  assert.equal(jan.incomeTarget, 6500);
  assert.equal(jan.totalPlanned, 900);
  assert.equal(jan.totalActual, 750);
  assert.equal(jan.totalRemaining, 150);
  const janGrocery = jan.items.find((i) => i.id === 'bud-grocery');
  assert.equal(janGrocery.isMonthPlannedOverride, true);
  assert.equal(janGrocery.status, 'over');
  assert.equal(janGrocery.remaining, -50);
});

test('monthlyBudgetPlan is strictly isolated and never affects checking balance cashflow planners', () => {
  const baseState = {
    checkingBalance: 4000,
    safetyBuffer: 500,
    items: [
      { id: 'cc11', name: 'CC 11th', type: 'expense', category: 'credit_card', amount: 1000, frequency: 'monthly', dueDay: 11, active: true, paidOccurrences: [] },
    ],
  };

  const stateWithHugeBudget = {
    ...baseState,
    monthlyBudgetPlan: {
      monthlyIncomeTarget: 15000,
      monthlyIncomeTargets: {},
      items: [
        { id: 'b1', name: 'Groceries', category: 'grocery', plannedAmount: 5000, active: true, monthlyData: { '2026-12': { actualAmount: 4500 } } },
        { id: 'b2', name: 'Gas', category: 'gas', plannedAmount: 3000, active: true, monthlyData: {} },
      ],
    },
  };

  const m1 = computeDashboardMetrics(baseState, '2026-12-04', 'rest_of_month');
  const m2 = computeDashboardMetrics(stateWithHugeBudget, '2026-12-04', 'rest_of_month');

  assert.equal(m2.unpaidExpensesTotal, m1.unpaidExpensesTotal);
  assert.equal(m2.requiredCheckingFund, m1.requiredCheckingFund);
  assert.equal(m2.lowestWithIncome.balance, m1.lowestWithIncome.balance);

  const r1 = computeMonthlyRollup(baseState, '2026-12', 2, '2026-12-04');
  const r2 = computeMonthlyRollup(stateWithHugeBudget, '2026-12', 2, '2026-12-04');
  assert.deepEqual(r2, r1);
});
