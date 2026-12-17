/**
 * Standalone Monthly Budget Planner module (Planning Only).
 * Completely isolated from checking account cashflow projections and due-date planners.
 */

export const BUDGET_CATEGORY_META = {
  mortgage: { label: 'Mortgage / Home', color: '#0ea5e9' },
  utilities: { label: 'Utilities', color: '#f59e0b' },
  hoa: { label: 'HOA', color: '#14b8a6' },
  food: { label: 'Food & Dining', color: '#ec4899' },
  grocery: { label: 'Groceries', color: '#10b981' },
  gas: { label: 'Gas & Fuel', color: '#f97316' },
  credit_card: { label: 'Credit Cards', color: '#6366f1' },
  insurance: { label: 'Insurance', color: '#8b5cf6' },
  healthcare: { label: 'Healthcare', color: '#ef4444' },
  shopping: { label: 'Shopping & Personal', color: '#06b6d4' },
  entertainment: { label: 'Entertainment', color: '#a855f7' },
  savings: { label: 'Savings / Target', color: '#22c55e' },
  other: { label: 'Other', color: '#94a3b8' },
};

export const PREDEFINED_BUDGET_TEMPLATES = [
  { id: 'bud-mortgage', name: 'Mortgage / Rent', category: 'mortgage', plannedAmount: 2150, notes: 'Monthly housing target' },
  { id: 'bud-utilities', name: 'Utilities (Electric, Water, Internet)', category: 'utilities', plannedAmount: 355, notes: 'Power, gas, water & broadband' },
  { id: 'bud-hoa', name: 'HOA Dues', category: 'hoa', plannedAmount: 185, notes: 'Homeowners association budget' },
  { id: 'bud-grocery', name: 'Groceries', category: 'grocery', plannedAmount: 650, notes: 'Supermarket & household staples' },
  { id: 'bud-food', name: 'Food & Dining Out', category: 'food', plannedAmount: 350, notes: 'Restaurants, coffee & takeout' },
  { id: 'bud-gas', name: 'Gas & Fuel', category: 'gas', plannedAmount: 220, notes: 'Vehicle fuel & commute' },
  { id: 'bud-insurance', name: 'Insurance', category: 'insurance', plannedAmount: 240, notes: 'Auto, home & umbrella' },
  { id: 'bud-healthcare', name: 'Healthcare / Medical', category: 'healthcare', plannedAmount: 150, notes: 'Co-pays & pharmacy' },
  { id: 'bud-shopping', name: 'Shopping & Personal', category: 'shopping', plannedAmount: 250, notes: 'Clothing, home & misc' },
  { id: 'bud-savings', name: 'Monthly Savings Goal', category: 'savings', plannedAmount: 500, notes: 'Emergency / investment target' },
];

function roundCurrency(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function createDefaultBudgetPlan() {
  return {
    monthlyIncomeTarget: 6400,
    monthlyIncomeTargets: {},
    items: PREDEFINED_BUDGET_TEMPLATES.map((tpl) => ({
      id: tpl.id,
      name: tpl.name,
      category: tpl.category,
      plannedAmount: tpl.plannedAmount,
      active: true,
      notes: tpl.notes,
      monthlyData: {},
    })),
  };
}

/**
 * Computes monthly budget totals, per-item resolved planned vs. actual spend,
 * category summaries, and remaining budget for a given YYYY-MM month key.
 */
export function computeMonthlyBudgetMetrics(budgetPlan, monthKey) {
  const plan = budgetPlan && typeof budgetPlan === 'object' ? budgetPlan : createDefaultBudgetPlan();
  const rawItems = Array.isArray(plan.items) ? plan.items : [];

  const hasIncomeOverride = Boolean(
    plan.monthlyIncomeTargets &&
      typeof plan.monthlyIncomeTargets === 'object' &&
      plan.monthlyIncomeTargets[monthKey] != null
  );

  const incomeTarget = hasIncomeOverride
    ? Math.max(0, roundCurrency(plan.monthlyIncomeTargets[monthKey]))
    : Math.max(0, roundCurrency(plan.monthlyIncomeTarget || 0));

  let totalPlanned = 0;
  let totalActual = 0;
  const categoryTotals = new Map();
  const resolvedItems = [];

  for (const item of rawItems) {
    const monthEntry = item.monthlyData?.[monthKey] || null;
    const isActive = item.active !== false;
    const isMonthPlannedOverride = Boolean(monthEntry && monthEntry.plannedAmount != null);
    const plannedAmount = isMonthPlannedOverride
      ? Math.max(0, roundCurrency(monthEntry.plannedAmount))
      : Math.max(0, roundCurrency(item.plannedAmount || 0));
    const actualAmount = monthEntry && monthEntry.actualAmount != null
      ? Math.max(0, roundCurrency(monthEntry.actualAmount))
      : 0;
    const notes = monthEntry && typeof monthEntry.notes === 'string'
      ? monthEntry.notes
      : String(item.notes || '');
    const remaining = roundCurrency(plannedAmount - actualAmount);
    const pctUsed = plannedAmount > 0 ? Math.round((actualAmount / plannedAmount) * 100) : actualAmount > 0 ? 100 : 0;

    const status = !isActive
      ? 'paused'
      : actualAmount > plannedAmount
      ? 'over'
      : plannedAmount > 0 && actualAmount / plannedAmount >= 0.85
      ? 'near'
      : 'on_track';

    const resolved = {
      id: item.id,
      name: item.name,
      category: BUDGET_CATEGORY_META[item.category] ? item.category : 'other',
      defaultPlannedAmount: Math.max(0, roundCurrency(item.plannedAmount || 0)),
      plannedAmount,
      actualAmount,
      remaining,
      pctUsed,
      status,
      active: isActive,
      notes,
      isMonthPlannedOverride,
    };
    resolvedItems.push(resolved);

    if (!isActive) continue;
    totalPlanned = roundCurrency(totalPlanned + plannedAmount);
    totalActual = roundCurrency(totalActual + actualAmount);

    const catKey = resolved.category;
    if (!categoryTotals.has(catKey)) {
      categoryTotals.set(catKey, {
        category: catKey,
        label: BUDGET_CATEGORY_META[catKey]?.label || 'Other',
        color: BUDGET_CATEGORY_META[catKey]?.color || '#94a3b8',
        planned: 0,
        actual: 0,
      });
    }
    const cat = categoryTotals.get(catKey);
    cat.planned = roundCurrency(cat.planned + plannedAmount);
    cat.actual = roundCurrency(cat.actual + actualAmount);
  }

  const categoryBreakdown = Array.from(categoryTotals.values())
    .map((c) => ({
      ...c,
      remaining: roundCurrency(c.planned - c.actual),
      pctUsed: c.planned > 0 ? Math.round((c.actual / c.planned) * 100) : c.actual > 0 ? 100 : 0,
    }))
    .sort((a, b) => b.planned - a.planned || b.actual - a.actual);

  const totalRemaining = roundCurrency(totalPlanned - totalActual);
  const unallocatedIncome = roundCurrency(incomeTarget - totalPlanned);
  const overallPctUsed = totalPlanned > 0 ? Math.round((totalActual / totalPlanned) * 100) : 0;
  const allocationPct = incomeTarget > 0 ? Math.round((totalPlanned / incomeTarget) * 100) : 0;

  return {
    monthKey,
    incomeTarget,
    hasIncomeOverride,
    totalPlanned,
    totalActual,
    totalRemaining,
    unallocatedIncome,
    overallPctUsed,
    allocationPct,
    items: resolvedItems,
    categoryBreakdown,
  };
}
