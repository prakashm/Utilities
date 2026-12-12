/**
 * Shared cash-flow projection and checking balance calculation engine.
 * Pure ES module with zero environment-specific dependencies so both Node tests
 * and the browser UI compute identical numbers.
 */

export const CATEGORY_META = {
  credit_card: { label: 'Credit Cards', color: '#6366f1', icon: 'card' },
  home: { label: 'Home / Mortgage', color: '#0ea5e9', icon: 'home' },
  hoa: { label: 'HOA', color: '#14b8a6', icon: 'building' },
  utilities: { label: 'Utilities', color: '#f59e0b', icon: 'bolt' },
  insurance: { label: 'Insurance', color: '#8b5cf6', icon: 'shield' },
  auto: { label: 'Auto / Transport', color: '#ec4899', icon: 'car' },
  subscriptions: { label: 'Subscriptions', color: '#64748b', icon: 'repeat' },
  income: { label: 'Income / Deposit', color: '#10b981', icon: 'arrow_down' },
  other: { label: 'Other', color: '#94a3b8', icon: 'tag' },
};

export const FREQUENCY_META = {
  monthly: { label: 'Monthly', monthlyFactor: 1 },
  biweekly: { label: 'Bi-weekly', monthlyFactor: 26 / 12 },
  weekly: { label: 'Weekly', monthlyFactor: 52 / 12 },
  quarterly: { label: 'Quarterly', monthlyFactor: 1 / 3 },
  annual: { label: 'Annual', monthlyFactor: 1 / 12 },
  one_time: { label: 'One-time', monthlyFactor: 0 },
};

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function toDateKey(year, month, day) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function parseDateKey(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!match) {
    throw new Error(`Invalid date key: ${dateKey}`);
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

export function clampDay(year, month, targetDay) {
  const maxDay = daysInMonth(year, month);
  const safeDay = Math.max(1, Math.min(31, Number(targetDay) || 1));
  return Math.min(safeDay, maxDay);
}

export function addDays(dateKey, deltaDays) {
  const { year, month, day } = parseDateKey(dateKey);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return toDateKey(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function diffDays(startKey, endKey) {
  const a = parseDateKey(startKey);
  const b = parseDateKey(endKey);
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / 86400000);
}

export function getTodayDateKey(now = new Date()) {
  return toDateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function toMonthKey(dateKey) {
  return String(dateKey || '').slice(0, 7);
}

export function parseMonthKey(monthKey) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ''));
  if (!match) {
    throw new Error(`Invalid month key: ${monthKey}`);
  }
  return { year: Number(match[1]), month: Number(match[2]) };
}

export function shiftMonthKey(monthKey, deltaMonths) {
  const { year, month } = parseMonthKey(monthKey);
  const total = year * 12 + (month - 1) + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return `${nextYear}-${pad2(nextMonth)}`;
}

export function getMonthBounds(monthKey) {
  const { year, month } = parseMonthKey(monthKey);
  return {
    startDateKey: toDateKey(year, month, 1),
    endDateKey: toDateKey(year, month, daysInMonth(year, month)),
  };
}

export function getHorizonBounds(referenceDateKey, horizonMode = 'next_30') {
  const { year, month } = parseDateKey(referenceDateKey);
  const monthStart = toDateKey(year, month, 1);
  const monthEnd = toDateKey(year, month, daysInMonth(year, month));

  switch (horizonMode) {
    case 'next_14':
      return { startDateKey: referenceDateKey, endDateKey: addDays(referenceDateKey, 14), projectionStartKey: referenceDateKey };
    case 'next_30':
      return { startDateKey: referenceDateKey, endDateKey: addDays(referenceDateKey, 30), projectionStartKey: referenceDateKey };
    case 'next_60':
      return { startDateKey: referenceDateKey, endDateKey: addDays(referenceDateKey, 60), projectionStartKey: referenceDateKey };
    case 'rest_of_month':
      return { startDateKey: referenceDateKey, endDateKey: monthEnd, projectionStartKey: referenceDateKey };
    case 'full_month':
      return { startDateKey: monthStart, endDateKey: monthEnd, projectionStartKey: referenceDateKey };
    default:
      return { startDateKey: referenceDateKey, endDateKey: addDays(referenceDateKey, 30), projectionStartKey: referenceDateKey };
  }
}

function getRecurringMonthDates(item, startDateKey, endDateKey, stepMonths) {
  const start = parseDateKey(startDateKey);
  const end = parseDateKey(endDateKey);
  const anchor = item.anchorDate ? parseDateKey(item.anchorDate) : { year: start.year, month: item.dueMonth || start.month, day: item.dueDay || 1 };
  const baseTargetDay = Number(item.dueDay) || anchor.day || 1;
  const dates = [];

  let cursorYear = start.year;
  let cursorMonth = start.month;

  while (cursorYear < end.year || (cursorYear === end.year && cursorMonth <= end.month)) {
    const monthDiff = (cursorYear - anchor.year) * 12 + (cursorMonth - anchor.month);
    const matchesCadence = stepMonths === 1 || ((monthDiff % stepMonths) + stepMonths) % stepMonths === 0;
    const respectsAnchorStart = !item.anchorDate || monthDiff >= 0;

    if (matchesCadence && respectsAnchorStart) {
      const monthKey = `${cursorYear}-${pad2(cursorMonth)}`;
      const monthOv = item.monthlyOverrides?.[monthKey];
      if (!monthOv?.skipped) {
        const targetDay = Number(monthOv?.dueDay) || baseTargetDay;
        const day = clampDay(cursorYear, cursorMonth, targetDay);
        const dateKey = toDateKey(cursorYear, cursorMonth, day);
        if (dateKey >= startDateKey && dateKey <= endDateKey && (!item.anchorDate || dateKey >= item.anchorDate)) {
          dates.push(dateKey);
        }
      }
    }

    cursorMonth += 1;
    if (cursorMonth > 12) {
      cursorMonth = 1;
      cursorYear += 1;
    }
  }

  return dates;
}

function getFixedIntervalDates(item, startDateKey, endDateKey, stepDays) {
  const anchorKey = item.anchorDate || startDateKey;
  const dates = [];
  let cursor = anchorKey;

  if (cursor < startDateKey) {
    const gap = diffDays(cursor, startDateKey);
    const jumps = Math.ceil(gap / stepDays);
    cursor = addDays(cursor, jumps * stepDays);
  }

  while (cursor <= endDateKey) {
    if (cursor >= startDateKey && cursor >= anchorKey) {
      dates.push(cursor);
    }
    cursor = addDays(cursor, stepDays);
  }

  return dates;
}

/**
 * Generates concrete dated occurrences for all active items inside [startDateKey, endDateKey].
 */
export function generateOccurrences(items, startDateKey, endDateKey) {
  const occurrences = [];

  for (const item of items || []) {
    if (item.active === false) continue;

    let dates = [];
    const freq = item.frequency || 'monthly';

    if (freq === 'monthly') {
      dates = getRecurringMonthDates(item, startDateKey, endDateKey, 1);
    } else if (freq === 'quarterly') {
      dates = getRecurringMonthDates(item, startDateKey, endDateKey, 3);
    } else if (freq === 'annual') {
      dates = getRecurringMonthDates(item, startDateKey, endDateKey, 12);
    } else if (freq === 'biweekly') {
      dates = getFixedIntervalDates(item, startDateKey, endDateKey, 14);
    } else if (freq === 'weekly') {
      dates = getFixedIntervalDates(item, startDateKey, endDateKey, 7);
    } else if (freq === 'one_time') {
      if (item.anchorDate && item.anchorDate >= startDateKey && item.anchorDate <= endDateKey) {
        dates = [item.anchorDate];
      }
    }

    const paidSet = new Set(Array.isArray(item.paidOccurrences) ? item.paidOccurrences : []);

    for (const dateKey of dates) {
      const monthKey = toMonthKey(dateKey);
      const monthOv = item.monthlyOverrides?.[monthKey];
      if (monthOv?.skipped) continue;

      const resolvedAmount = monthOv && monthOv.amount != null ? Number(monthOv.amount) : Number(item.amount) || 0;
      const resolvedNotes = monthOv && typeof monthOv.notes === 'string' ? monthOv.notes : (item.notes || '');
      const resolvedAutopay = monthOv && typeof monthOv.autopay === 'boolean' ? monthOv.autopay : Boolean(item.autopay);
      const isMonthOverride = Boolean(
        monthOv && (monthOv.amount != null || monthOv.dueDay != null || monthOv.notes != null || monthOv.autopay != null)
      );

      occurrences.push({
        occurrenceId: `${item.id}::${dateKey}`,
        itemId: item.id,
        date: dateKey,
        monthKey,
        name: item.name,
        type: item.type === 'income' ? 'income' : 'expense',
        category: item.category || (item.type === 'income' ? 'income' : 'other'),
        amount: Math.max(0, resolvedAmount),
        defaultAmount: Math.max(0, Number(item.amount) || 0),
        autopay: resolvedAutopay,
        frequency: freq,
        notes: resolvedNotes,
        isPaid: paidSet.has(dateKey),
        isMonthOverride,
      });
    }
  }

  occurrences.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.type !== b.type) return a.type === 'income' ? -1 : 1;
    return b.amount - a.amount;
  });

  return occurrences;
}

export function roundCurrency(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/**
 * Computes full dashboard KPIs, funding gaps, category breakdown, and daily running balance timeline.
 */
export function computeDashboardMetrics(state, referenceDateKey, horizonMode = 'next_30', options = {}) {
  const checkingBalance = options.overrideCheckingBalance != null ? Number(options.overrideCheckingBalance) || 0 : Number(state.checkingBalance) || 0;
  const safetyBuffer = options.overrideSafetyBuffer != null ? Math.max(0, Number(options.overrideSafetyBuffer) || 0) : Math.max(0, Number(state.safetyBuffer) || 0);
  const items = Array.isArray(state.items) ? state.items : [];
  const { startDateKey, endDateKey, projectionStartKey } = options.overrideBounds || getHorizonBounds(referenceDateKey, horizonMode);

  const windowOccurrences = generateOccurrences(items, startDateKey, endDateKey);

  // For balance projection, only count events from today (projectionStartKey) forward,
  // plus track any earlier unpaid items in full_month view as overdue.
  const overdueOccurrences = windowOccurrences.filter(
    (occ) => occ.date < projectionStartKey && !occ.isPaid && occ.type === 'expense'
  );
  const upcomingOccurrences = windowOccurrences.filter((occ) => occ.date >= projectionStartKey);

  let unpaidExpensesTotal = 0;
  let paidExpensesTotal = 0;
  let upcomingIncomeTotal = 0;
  let receivedIncomeTotal = 0;

  for (const occ of windowOccurrences) {
    if (occ.type === 'expense') {
      if (occ.isPaid) {
        paidExpensesTotal += occ.amount;
      } else {
        unpaidExpensesTotal += occ.amount;
      }
    } else {
      if (occ.isPaid) {
        receivedIncomeTotal += occ.amount;
      } else {
        upcomingIncomeTotal += occ.amount;
      }
    }
  }

  unpaidExpensesTotal = roundCurrency(unpaidExpensesTotal);
  paidExpensesTotal = roundCurrency(paidExpensesTotal);
  upcomingIncomeTotal = roundCurrency(upcomingIncomeTotal);
  receivedIncomeTotal = roundCurrency(receivedIncomeTotal);

  // Build daily timeline from projectionStartKey through endDateKey
  const totalDays = Math.max(0, diffDays(projectionStartKey, endDateKey));
  const eventsByDate = new Map();
  for (const occ of upcomingOccurrences) {
    if (!eventsByDate.has(occ.date)) eventsByDate.set(occ.date, []);
    eventsByDate.get(occ.date).push(occ);
  }

  // Overdue unpaid expenses in full_month mode are due immediately on projectionStartKey
  const overdueAmount = roundCurrency(overdueOccurrences.reduce((sum, o) => sum + o.amount, 0));

  let runningWithIncome = checkingBalance - overdueAmount;
  let runningBillsOnly = checkingBalance - overdueAmount;

  let lowestWithIncome = { balance: runningWithIncome, date: projectionStartKey };
  let lowestBillsOnly = { balance: runningBillsOnly, date: projectionStartKey };

  const timeline = [];

  for (let i = 0; i <= totalDays; i += 1) {
    const dateKey = addDays(projectionStartKey, i);
    const dayEvents = eventsByDate.get(dateKey) || [];

    let dayExpenseUnpaid = 0;
    let dayIncomePending = 0;

    for (const ev of dayEvents) {
      if (ev.isPaid) continue;
      if (ev.type === 'expense') {
        dayExpenseUnpaid += ev.amount;
      } else {
        dayIncomePending += ev.amount;
      }
    }

    runningWithIncome = roundCurrency(runningWithIncome + dayIncomePending - dayExpenseUnpaid);
    runningBillsOnly = roundCurrency(runningBillsOnly - dayExpenseUnpaid);

    if (runningWithIncome < lowestWithIncome.balance) {
      lowestWithIncome = { balance: runningWithIncome, date: dateKey };
    }
    if (runningBillsOnly < lowestBillsOnly.balance) {
      lowestBillsOnly = { balance: runningBillsOnly, date: dateKey };
    }

    timeline.push({
      date: dateKey,
      dayExpenseUnpaid: roundCurrency(dayExpenseUnpaid),
      dayIncomePending: roundCurrency(dayIncomePending),
      balanceWithIncome: runningWithIncome,
      balanceBillsOnly: runningBillsOnly,
      events: dayEvents,
    });
  }

  const requiredCheckingFund = roundCurrency(unpaidExpensesTotal + safetyBuffer);
  const billsOnlySurplus = roundCurrency(checkingBalance - requiredCheckingFund);
  const billsOnlyShortfall = roundCurrency(Math.max(0, requiredCheckingFund - checkingBalance));

  const timingShortfallWithIncome = roundCurrency(Math.max(0, safetyBuffer - lowestWithIncome.balance));
  const endingBalanceWithIncome = timeline.length ? timeline[timeline.length - 1].balanceWithIncome : checkingBalance;
  const endingBalanceBillsOnly = timeline.length ? timeline[timeline.length - 1].balanceBillsOnly : checkingBalance;

  // Monthly normalized obligation baseline & category breakdown
  const categoryMap = new Map();
  let monthlyBaselineExpenses = 0;
  let monthlyBaselineIncome = 0;

  for (const item of items) {
    if (item.active === false) continue;
    const factor = FREQUENCY_META[item.frequency]?.monthlyFactor ?? 1;
    const monthlyAmount = (Number(item.amount) || 0) * factor;

    if (item.type === 'income') {
      monthlyBaselineIncome += monthlyAmount;
      continue;
    }

    monthlyBaselineExpenses += monthlyAmount;
    const cat = item.category || 'other';
    if (!categoryMap.has(cat)) {
      categoryMap.set(cat, {
        category: cat,
        label: CATEGORY_META[cat]?.label || 'Other',
        color: CATEGORY_META[cat]?.color || '#94a3b8',
        monthlyAmount: 0,
        windowUnpaidAmount: 0,
        windowTotalAmount: 0,
      });
    }
    categoryMap.get(cat).monthlyAmount += monthlyAmount;
  }

  for (const occ of windowOccurrences) {
    if (occ.type !== 'expense') continue;
    const cat = occ.category || 'other';
    if (!categoryMap.has(cat)) {
      categoryMap.set(cat, {
        category: cat,
        label: CATEGORY_META[cat]?.label || 'Other',
        color: CATEGORY_META[cat]?.color || '#94a3b8',
        monthlyAmount: 0,
        windowUnpaidAmount: 0,
        windowTotalAmount: 0,
      });
    }
    const entry = categoryMap.get(cat);
    entry.windowTotalAmount += occ.amount;
    if (!occ.isPaid) {
      entry.windowUnpaidAmount += occ.amount;
    }
  }

  const categoryBreakdown = Array.from(categoryMap.values())
    .map((entry) => ({
      ...entry,
      monthlyAmount: roundCurrency(entry.monthlyAmount),
      windowUnpaidAmount: roundCurrency(entry.windowUnpaidAmount),
      windowTotalAmount: roundCurrency(entry.windowTotalAmount),
    }))
    .sort((a, b) => b.windowUnpaidAmount - a.windowUnpaidAmount || b.monthlyAmount - a.monthlyAmount);

  // Next due upcoming expenses (next 5 unpaid)
  const nextDueExpenses = windowOccurrences.filter((o) => o.type === 'expense' && !o.isPaid).slice(0, 5);

  return {
    referenceDateKey,
    horizonMode,
    startDateKey,
    endDateKey,
    checkingBalance: roundCurrency(checkingBalance),
    safetyBuffer: roundCurrency(safetyBuffer),
    unpaidExpensesTotal,
    paidExpensesTotal,
    upcomingIncomeTotal,
    receivedIncomeTotal,
    overdueCount: overdueOccurrences.length,
    overdueAmount,
    requiredCheckingFund,
    billsOnlySurplus,
    billsOnlyShortfall,
    timingShortfallWithIncome,
    lowestWithIncome,
    lowestBillsOnly,
    endingBalanceWithIncome,
    endingBalanceBillsOnly,
    monthlyBaselineExpenses: roundCurrency(monthlyBaselineExpenses),
    monthlyBaselineIncome: roundCurrency(monthlyBaselineIncome),
    windowOccurrences,
    nextDueExpenses,
    timeline,
    categoryBreakdown,
  };
}

/**
 * Resolves effective starting balance, buffer, and projection bounds for a chosen month.
 * For the current month, uses the live balance/horizon; for future months, uses either
 * the saved monthly snapshot or the projected carryover from today through the prior month end.
 */
export function getEffectiveMonthContext(state, selectedMonthKey, todayKey = getTodayDateKey(), horizonMode = 'next_30') {
  const currentMonthKey = toMonthKey(todayKey);
  const isCurrentMonth = selectedMonthKey === currentMonthKey;
  const snapshot = state.monthlySnapshots?.[selectedMonthKey];
  const baseBuffer = Math.max(0, Number(state.safetyBuffer) || 0);
  const safetyBuffer = snapshot && snapshot.safetyBuffer != null ? Math.max(0, Number(snapshot.safetyBuffer) || 0) : baseBuffer;

  const bounds = isCurrentMonth
    ? getHorizonBounds(todayKey, horizonMode)
    : (() => {
        const mb = getMonthBounds(selectedMonthKey);
        return { ...mb, projectionStartKey: mb.startDateKey };
      })();

  let projectedCarryover = Number(state.checkingBalance) || 0;
  if (selectedMonthKey > currentMonthKey) {
    const priorDayEnd = addDays(bounds.startDateKey, -1);
    const bridgeOccurrences = generateOccurrences(state.items, todayKey, priorDayEnd);
    let bal = Number(state.checkingBalance) || 0;
    for (const occ of bridgeOccurrences) {
      if (occ.isPaid) continue;
      bal += occ.type === 'income' ? occ.amount : -occ.amount;
    }
    projectedCarryover = roundCurrency(bal);
  }

  let checkingBalance;
  if (snapshot && snapshot.checkingBalance != null) {
    checkingBalance = roundCurrency(snapshot.checkingBalance);
  } else if (isCurrentMonth) {
    checkingBalance = roundCurrency(state.checkingBalance || 0);
  } else {
    checkingBalance = projectedCarryover;
  }

  return {
    selectedMonthKey,
    currentMonthKey,
    isCurrentMonth,
    isFutureMonth: selectedMonthKey > currentMonthKey,
    isPastMonth: selectedMonthKey < currentMonthKey,
    isSavedSnapshot: Boolean(snapshot),
    checkingBalance,
    safetyBuffer,
    projectedCarryover,
    bounds,
  };
}

/**
 * Computes summary cards across a sequence of months for the Monthly Overview strip.
 */
export function computeMonthlyRollup(state, startMonthKey, count = 4, todayKey = getTodayDateKey()) {
  const summaries = [];
  for (let i = 0; i < count; i += 1) {
    const monthKey = shiftMonthKey(startMonthKey, i);
    const ctx = getEffectiveMonthContext(state, monthKey, todayKey, 'full_month');
    const mb = getMonthBounds(monthKey);
    const metrics = computeDashboardMetrics(state, ctx.isCurrentMonth ? todayKey : mb.startDateKey, 'full_month', {
      overrideBounds: { ...mb, projectionStartKey: ctx.isCurrentMonth ? todayKey : mb.startDateKey },
      overrideCheckingBalance: ctx.checkingBalance,
      overrideSafetyBuffer: ctx.safetyBuffer,
    });

    const totalExpenses = roundCurrency(metrics.unpaidExpensesTotal + metrics.paidExpensesTotal);
    const totalIncome = roundCurrency(metrics.upcomingIncomeTotal + metrics.receivedIncomeTotal);
    const customizedCount = (state.items || []).filter((item) => {
      const ov = item.monthlyOverrides?.[monthKey];
      return Boolean(ov && (ov.amount != null || ov.dueDay != null || ov.notes != null || ov.skipped));
    }).length;

    summaries.push({
      monthKey,
      isCurrentMonth: ctx.isCurrentMonth,
      isSavedSnapshot: ctx.isSavedSnapshot,
      checkingBalance: ctx.checkingBalance,
      safetyBuffer: ctx.safetyBuffer,
      totalExpenses,
      unpaidExpenses: metrics.unpaidExpensesTotal,
      totalIncome,
      requiredCheckingFund: metrics.requiredCheckingFund,
      billsOnlyShortfall: metrics.billsOnlyShortfall,
      timingShortfallWithIncome: metrics.timingShortfallWithIncome,
      lowestWithIncome: metrics.lowestWithIncome,
      customizedCount,
    });
  }
  return summaries;
}

/**
 * Generates realistic starter data aligned with common checking obligations
 * (credit cards due on 11th & 15th, mortgage, HOA, utilities, paycheck).
 */
export function createStarterState(referenceDateKey = getTodayDateKey()) {
  return {
    accountName: 'Primary Checking',
    checkingBalance: 5400,
    safetyBuffer: 1000,
    isDemoData: true,
    updatedAt: new Date().toISOString(),
    monthlySnapshots: {},
    items: [
      {
        id: 'home-mortgage',
        name: 'Home Mortgage Payment',
        type: 'expense',
        category: 'home',
        amount: 2150,
        frequency: 'monthly',
        dueDay: 1,
        autopay: true,
        active: true,
        notes: 'Primary residence monthly mortgage',
        paidOccurrences: [],
      },
      {
        id: 'hoa-dues',
        name: 'HOA Monthly Dues',
        type: 'expense',
        category: 'hoa',
        amount: 185,
        frequency: 'monthly',
        dueDay: 5,
        autopay: true,
        active: true,
        notes: 'Community association fee',
        paidOccurrences: [],
      },
      {
        id: 'cc-11th',
        name: 'Credit Card (11th Due)',
        type: 'expense',
        category: 'credit_card',
        amount: 1000,
        frequency: 'monthly',
        dueDay: 11,
        autopay: true,
        active: true,
        notes: 'Statement balance — update monthly',
        paidOccurrences: [],
      },
      {
        id: 'cc-15th',
        name: 'Credit Card (15th Due)',
        type: 'expense',
        category: 'credit_card',
        amount: 2000,
        frequency: 'monthly',
        dueDay: 15,
        autopay: true,
        active: true,
        notes: 'Primary rewards card statement',
        paidOccurrences: [],
      },
      {
        id: 'util-electric',
        name: 'Electric & Gas Utility',
        type: 'expense',
        category: 'utilities',
        amount: 195,
        frequency: 'monthly',
        dueDay: 18,
        autopay: true,
        active: true,
        notes: 'Power & heating bill',
        paidOccurrences: [],
      },
      {
        id: 'util-water',
        name: 'Water, Sewer & Trash',
        type: 'expense',
        category: 'utilities',
        amount: 85,
        frequency: 'monthly',
        dueDay: 22,
        autopay: false,
        active: true,
        notes: 'Municipal utility billing',
        paidOccurrences: [],
      },
      {
        id: 'util-internet',
        name: 'Fiber Internet',
        type: 'expense',
        category: 'utilities',
        amount: 75,
        frequency: 'monthly',
        dueDay: 25,
        autopay: true,
        active: true,
        notes: 'Home broadband',
        paidOccurrences: [],
      },
      {
        id: 'auto-insurance',
        name: 'Auto & Home Insurance',
        type: 'expense',
        category: 'insurance',
        amount: 240,
        frequency: 'monthly',
        dueDay: 27,
        autopay: true,
        active: true,
        notes: 'Bundled policy premium',
        paidOccurrences: [],
      },
      {
        id: 'income-paycheck-1',
        name: 'Paycheck / Direct Deposit (1st)',
        type: 'income',
        category: 'income',
        amount: 3200,
        frequency: 'monthly',
        dueDay: 1,
        autopay: true,
        active: true,
        notes: 'Scheduled payroll deposit',
        paidOccurrences: [],
      },
      {
        id: 'income-paycheck-15',
        name: 'Paycheck / Direct Deposit (15th)',
        type: 'income',
        category: 'income',
        amount: 3200,
        frequency: 'monthly',
        dueDay: 15,
        autopay: true,
        active: true,
        notes: 'Scheduled payroll deposit',
        paidOccurrences: [],
      },
    ],
    referenceDateOverride: null,
  };
}
