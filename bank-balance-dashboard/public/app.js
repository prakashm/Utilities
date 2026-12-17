import {
  CATEGORY_META,
  FREQUENCY_META,
  computeDashboardMetrics,
  computeMonthlyRollup,
  daysInMonth,
  diffDays,
  generateOccurrences,
  getEffectiveMonthContext,
  getTodayDateKey,
  parseDateKey,
  parseMonthKey,
  roundCurrency,
  shiftMonthKey,
  toDateKey,
  toMonthKey,
} from '/shared/cashflow.js';
import {
  BUDGET_CATEGORY_META,
  PREDEFINED_BUDGET_TEMPLATES,
  computeMonthlyBudgetMetrics,
  createDefaultBudgetPlan,
} from '/shared/budgets.js';

const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const SHORT_DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const MONTH_YEAR = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const SHORT_MONTH_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

const ui = {
  horizon: 'next_30',
  selectedMonthKey: toMonthKey(getTodayDateKey()),
  stripStartMonthKey: toMonthKey(getTodayDateKey()),
  activeTab: 'schedule',
  typeFilter: 'all',
  categoryFilter: 'all',
  searchQuery: '',
  calendarYear: null,
  calendarMonth: null,
  autoAdjustBalance: true,
  modalEditScope: 'month',
  budgetMonthKey: toMonthKey(getTodayDateKey()),
  budgetCategoryFilter: 'all',
  budgetSearchQuery: '',
};

let appState = null;
let vaultStatus = { encrypted: false, unlocked: true, cooldownMs: 0 };
let saveTimer = null;

function formatCurrency(val) {
  return USD.format(Number(val) || 0);
}

function formatDateLabel(dateKey) {
  const { year, month, day } = parseDateKey(dateKey);
  return SHORT_DATE.format(new Date(Date.UTC(year, month - 1, day)));
}

function formatRelativeDays(dateKey, todayKey) {
  const delta = diffDays(todayKey, dateKey);
  if (delta === 0) return 'Today';
  if (delta === 1) return 'Tomorrow';
  if (delta === -1) return 'Yesterday';
  if (delta < 0) return `${Math.abs(delta)}d ago`;
  return `In ${delta}d`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function ordinalDay(day) {
  const n = Number(day) || 1;
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

function setSaveStatus(text, isError = false) {
  const el = document.getElementById('saveStatus');
  el.textContent = text;
  el.style.color = isError ? 'var(--danger)' : 'var(--positive)';
}

async function fetchVaultStatus() {
  const res = await fetch('/api/vault/status', { cache: 'no-store' });
  if (!res.ok) throw new Error('Failed to load vault status');
  return res.json();
}

function showUnlockScreen(message = '') {
  appState = null;
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('unlockScreen').classList.remove('hidden');
  const errEl = document.getElementById('unlockError');
  if (message) {
    errEl.textContent = message;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }
  document.getElementById('unlockPasswordInput').value = '';
  document.getElementById('unlockPasswordInput').focus();
}

function showDashboardShell() {
  document.getElementById('unlockScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  updateVaultButtons();
}

function updateVaultButtons() {
  const secBtn = document.getElementById('vaultSecurityBtn');
  const lockBtn = document.getElementById('lockVaultBtn');
  if (vaultStatus.encrypted) {
    secBtn.textContent = '🔒 Encrypted';
    secBtn.title = 'Manage master password & encryption';
    lockBtn.classList.remove('hidden');
  } else {
    secBtn.textContent = '🔓 Encrypt Data';
    secBtn.title = 'Protect stored data with a master password';
    lockBtn.classList.add('hidden');
  }
}

function openSecurityModal() {
  const dialog = document.getElementById('securityModal');
  const statusBox = document.getElementById('securityStatusBox');
  const currentGroup = document.getElementById('currentPassGroup');
  const newPassLabel = document.getElementById('newPassLabel');
  const submitBtn = document.getElementById('submitEncryptionBtn');
  const exportEncBtn = document.getElementById('exportEncryptedBtn');
  const disableSection = document.getElementById('disableEncryptionSection');
  const errEl = document.getElementById('securityFormError');

  document.getElementById('enableEncryptionForm').reset();
  document.getElementById('disableEncryptionForm').reset();
  errEl.classList.add('hidden');

  if (vaultStatus.encrypted) {
    statusBox.className = 'security-status-box encrypted';
    statusBox.innerHTML = '<strong>Encrypted at Rest:</strong> Your ledger is encrypted with a master password and fresh one-time data keys on every save.';
    currentGroup.classList.remove('hidden');
    document.getElementById('secCurrentPasswordInput').required = true;
    newPassLabel.textContent = 'New Master Password (min 8 characters)';
    submitBtn.textContent = 'Rotate Master Password';
    exportEncBtn.classList.remove('hidden');
    disableSection.classList.remove('hidden');
  } else {
    statusBox.className = 'security-status-box';
    statusBox.innerHTML = '<strong>Not Encrypted:</strong> Data in <code>data/ledger.json</code> is currently stored in plaintext. Set a master password below to encrypt it.';
    currentGroup.classList.add('hidden');
    document.getElementById('secCurrentPasswordInput').required = false;
    newPassLabel.textContent = 'Master Password (min 8 characters)';
    submitBtn.textContent = 'Enable Encryption';
    exportEncBtn.classList.add('hidden');
    disableSection.classList.add('hidden');
  }

  dialog.showModal();
}

async function fetchState() {
  const res = await fetch('/api/state', { cache: 'no-store' });
  if (res.status === 423) {
    vaultStatus = { encrypted: true, unlocked: false, cooldownMs: 0 };
    showUnlockScreen();
    return null;
  }
  if (!res.ok) throw new Error('Failed to load dashboard data');
  return res.json();
}

function scheduleSave(immediate = false) {
  setSaveStatus('Saving...');
  clearTimeout(saveTimer);
  const run = async () => {
    try {
      const res = await fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(appState),
      });
      if (res.status === 423) {
        vaultStatus = { encrypted: true, unlocked: false, cooldownMs: 0 };
        showUnlockScreen('Session locked. Enter master password to continue.');
        return;
      }
      if (!res.ok) throw new Error('Save failed');
      appState = await res.json();
      setSaveStatus(vaultStatus.encrypted ? 'Encrypted & Saved' : 'Saved');
    } catch {
      setSaveStatus('Save failed', true);
    }
  };
  if (immediate) {
    return run();
  }
  saveTimer = setTimeout(run, 260);
}

function populateCategorySelects() {
  const filterSelect = document.getElementById('categoryFilterSelect');
  const modalSelect = document.getElementById('itemCategoryField');
  const budgetFilter = document.getElementById('budgetCategoryFilter');
  const budgetModalSelect = document.getElementById('budgetCategoryField');

  filterSelect.innerHTML = '<option value="all">All Categories</option>';
  modalSelect.innerHTML = '';
  budgetFilter.innerHTML = '<option value="all">All Budget Categories</option>';
  budgetModalSelect.innerHTML = '';

  for (const [key, meta] of Object.entries(CATEGORY_META)) {
    const opt1 = document.createElement('option');
    opt1.value = key;
    opt1.textContent = meta.label;
    filterSelect.appendChild(opt1);

    const opt2 = document.createElement('option');
    opt2.value = key;
    opt2.textContent = meta.label;
    modalSelect.appendChild(opt2);
  }

  for (const [key, meta] of Object.entries(BUDGET_CATEGORY_META)) {
    const bOpt1 = document.createElement('option');
    bOpt1.value = key;
    bOpt1.textContent = meta.label;
    budgetFilter.appendChild(bOpt1);

    const bOpt2 = document.createElement('option');
    bOpt2.value = key;
    bOpt2.textContent = meta.label;
    budgetModalSelect.appendChild(bOpt2);
  }
}

function formatMonthLabel(monthKey, short = false) {
  const { year, month } = parseMonthKey(monthKey);
  const dt = new Date(Date.UTC(year, month - 1, 1));
  return (short ? SHORT_MONTH_YEAR : MONTH_YEAR).format(dt);
}

function getSelectedMonthContext() {
  const todayKey = getTodayDateKey();
  return getEffectiveMonthContext(appState, ui.selectedMonthKey, todayKey, ui.horizon);
}

function ensureMonthSnapshotObject() {
  if (!appState.monthlySnapshots || typeof appState.monthlySnapshots !== 'object') {
    appState.monthlySnapshots = {};
  }
}

function saveCurrentBalanceForSelectedMonth(nextBalance, nextBuffer) {
  const todayKey = getTodayDateKey();
  const currentMonthKey = toMonthKey(todayKey);
  ensureMonthSnapshotObject();

  const ctx = getSelectedMonthContext();
  const bal = nextBalance != null ? roundCurrency(nextBalance) : ctx.checkingBalance;
  const buf = nextBuffer != null ? Math.max(0, roundCurrency(nextBuffer)) : ctx.safetyBuffer;

  appState.monthlySnapshots[ui.selectedMonthKey] = {
    checkingBalance: bal,
    safetyBuffer: buf,
    updatedAt: new Date().toISOString(),
  };

  if (ui.selectedMonthKey === currentMonthKey) {
    appState.checkingBalance = bal;
    appState.safetyBuffer = buf;
  }
}

function selectMonth(monthKey) {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) return;
  ui.selectedMonthKey = monthKey;
  ui.budgetMonthKey = monthKey;
  const { year, month } = parseMonthKey(monthKey);
  ui.calendarYear = year;
  ui.calendarMonth = month;

  const stripEnd = shiftMonthKey(ui.stripStartMonthKey, 3);
  if (monthKey < ui.stripStartMonthKey) {
    ui.stripStartMonthKey = monthKey;
  } else if (monthKey > stripEnd) {
    ui.stripStartMonthKey = shiftMonthKey(monthKey, -3);
  }
}

function renderMonthPlanner(monthCtx) {
  const todayKey = getTodayDateKey();
  document.getElementById('monthPickerInput').value = ui.selectedMonthKey;

  const tagEl = document.getElementById('monthSnapshotTag');
  const carryoverBtn = document.getElementById('useCarryoverBtn');
  const balLabel = document.getElementById('checkingBalanceLabel');
  const eyebrow = document.getElementById('balanceCardEyebrow');

  if (monthCtx.isCurrentMonth) {
    eyebrow.textContent = `Current Checking Account · ${formatMonthLabel(ui.selectedMonthKey, true)}`;
    balLabel.textContent = 'Current Available Balance';
    tagEl.textContent = monthCtx.isSavedSnapshot ? 'Current month · Saved' : 'Live current month';
    carryoverBtn.classList.add('hidden');
  } else {
    eyebrow.textContent = `Planned Checking · ${formatMonthLabel(ui.selectedMonthKey)}`;
    balLabel.textContent = `Starting Balance (${formatMonthLabel(ui.selectedMonthKey, true)})`;
    if (monthCtx.isSavedSnapshot) {
      tagEl.textContent = `Saved month plan · ${formatMonthLabel(ui.selectedMonthKey, true)}`;
      carryoverBtn.classList.toggle('hidden', !monthCtx.isFutureMonth);
    } else {
      tagEl.textContent = monthCtx.isFutureMonth
        ? `Projected carryover: ${formatCurrency(monthCtx.projectedCarryover)}`
        : `Historical view (${formatMonthLabel(ui.selectedMonthKey, true)})`;
      carryoverBtn.classList.add('hidden');
    }
  }

  // Horizon pills apply to current month; future/past months show full month
  document.querySelectorAll('.horizon-btn').forEach((btn) => {
    btn.disabled = !monthCtx.isCurrentMonth;
    btn.title = monthCtx.isCurrentMonth ? '' : 'Switch to This Month to change rolling day horizons';
  });

  const stripEl = document.getElementById('monthlyCardsStrip');
  const rollups = computeMonthlyRollup(appState, ui.stripStartMonthKey, 4, todayKey);
  stripEl.innerHTML = rollups
    .map((m) => {
      const isSelected = m.monthKey === ui.selectedMonthKey;
      const statusBadge = m.isCurrentMonth
        ? '<span class="badge-mini autopay">Current</span>'
        : m.isSavedSnapshot
        ? '<span class="badge-mini saved">Saved</span>'
        : '<span class="badge-mini">Projected</span>';
      const editedBadge = m.customizedCount > 0 ? `<span class="badge-mini month-ov">${m.customizedCount} edited</span>` : '';
      const gapText =
        m.timingShortfallWithIncome > 0
          ? `<span class="negative">Short ${formatCurrency(m.timingShortfallWithIncome)}</span>`
          : m.billsOnlyShortfall > 0
          ? `<span class="warning-text">Needs deposits</span>`
          : `<span class="positive">Funded</span>`;

      return `
        <button type="button" class="month-mini-card ${isSelected ? 'active' : ''}" data-select-month="${m.monthKey}">
          <div class="month-mini-top">
            <span class="month-mini-title">${escapeHtml(formatMonthLabel(m.monthKey, true))}</span>
            <span>${statusBadge} ${editedBadge}</span>
          </div>
          <div class="month-mini-stats">
            <span>Bills: <strong>${formatCurrency(m.totalExpenses)}</strong></span>
            <span>In: <strong>${formatCurrency(m.totalIncome)}</strong></span>
          </div>
          <div class="month-mini-footer">
            <span>Need ${formatCurrency(m.requiredCheckingFund)}</span>
            ${gapText}
          </div>
        </button>
      `;
    })
    .join('');
}

function renderSummaryAndAnalytics(metrics, monthCtx) {
  document.getElementById('accountNameLabel').textContent = appState.accountName || 'Primary Checking';
  document.getElementById('demoBanner').classList.toggle('hidden', !appState.isDemoData);

  const balInput = document.getElementById('checkingBalanceInput');
  if (document.activeElement !== balInput) {
    balInput.value = monthCtx.checkingBalance;
  }
  const bufInput = document.getElementById('safetyBufferInput');
  if (document.activeElement !== bufInput) {
    bufInput.value = monthCtx.safetyBuffer;
  }

  document.getElementById('windowRangeLabel').textContent =
    `${formatDateLabel(metrics.startDateKey)} – ${formatDateLabel(metrics.endDateKey)}`;

  // Verdict card
  const verdictCard = document.getElementById('verdictCard');
  const verdictBadge = document.getElementById('verdictBadge');
  const verdictHeadline = document.getElementById('verdictHeadline');
  const verdictDetail = document.getElementById('verdictDetail');

  verdictCard.classList.remove('funded', 'warning', 'shortfall');
  verdictBadge.classList.remove('funded', 'warning', 'shortfall');

  verdictHeadline.textContent = formatCurrency(metrics.requiredCheckingFund);
  document.getElementById('miniUnpaidBills').textContent = formatCurrency(metrics.unpaidExpensesTotal);
  document.getElementById('miniBuffer').textContent = formatCurrency(metrics.safetyBuffer);

  const surplusEl = document.getElementById('miniSurplus');
  const netCushionAfterBills = roundCurrency(metrics.checkingBalance - metrics.unpaidExpensesTotal);
  surplusEl.textContent = formatCurrency(netCushionAfterBills);
  surplusEl.className = netCushionAfterBills >= metrics.safetyBuffer ? 'positive' : netCushionAfterBills >= 0 ? 'warning-text' : 'negative';

  if (metrics.billsOnlyShortfall === 0) {
    verdictCard.classList.add('funded');
    verdictBadge.classList.add('funded');
    verdictBadge.textContent = `Funded (+${formatCurrency(metrics.billsOnlySurplus)})`;
    verdictDetail.textContent =
      `Your checking balance covers all ${formatCurrency(metrics.unpaidExpensesTotal)} in remaining bills plus your ${formatCurrency(metrics.safetyBuffer)} safety cushion.`;
  } else if (metrics.timingShortfallWithIncome === 0) {
    verdictCard.classList.add('warning');
    verdictBadge.classList.add('warning');
    verdictBadge.textContent = `Needs ${formatCurrency(metrics.billsOnlyShortfall)} w/o Deposits`;
    verdictDetail.textContent =
      `Bills-only coverage is short by ${formatCurrency(metrics.billsOnlyShortfall)}, but scheduled deposits keep your lowest balance at ${formatCurrency(metrics.lowestWithIncome.balance)} on ${formatDateLabel(metrics.lowestWithIncome.date)}.`;
  } else {
    verdictCard.classList.add('shortfall');
    verdictBadge.classList.add('shortfall');
    verdictBadge.textContent = `Transfer ${formatCurrency(metrics.timingShortfallWithIncome)} In`;
    verdictDetail.textContent =
      `Even with scheduled deposits, checking dips to ${formatCurrency(metrics.lowestWithIncome.balance)} on ${formatDateLabel(metrics.lowestWithIncome.date)} — transfer at least ${formatCurrency(metrics.timingShortfallWithIncome)} to maintain your ${formatCurrency(metrics.safetyBuffer)} cushion.`;
  }

  // KPI cards
  const unpaidCount = metrics.windowOccurrences.filter((o) => o.type === 'expense' && !o.isPaid).length;
  const totalWindowExpenses = metrics.unpaidExpensesTotal + metrics.paidExpensesTotal;
  const paidPct = totalWindowExpenses > 0 ? Math.min(100, Math.round((metrics.paidExpensesTotal / totalWindowExpenses) * 100)) : 100;

  document.getElementById('kpiUnpaid').textContent = formatCurrency(metrics.unpaidExpensesTotal);
  document.getElementById('kpiUnpaidSub').textContent =
    `${unpaidCount} unpaid bill${unpaidCount === 1 ? '' : 's'}${metrics.overdueCount ? ` (${metrics.overdueCount} overdue)` : ''}`;

  document.getElementById('kpiPaid').textContent = formatCurrency(metrics.paidExpensesTotal);
  document.getElementById('kpiPaidBar').style.width = `${paidPct}%`;

  document.getElementById('kpiIncome').textContent = formatCurrency(metrics.upcomingIncomeTotal);
  const incomeCount = metrics.windowOccurrences.filter((o) => o.type === 'income' && !o.isPaid).length;
  document.getElementById('kpiIncomeSub').textContent = `${incomeCount} pending deposit${incomeCount === 1 ? '' : 's'} in window`;

  const lowestEl = document.getElementById('kpiLowest');
  lowestEl.textContent = formatCurrency(metrics.lowestWithIncome.balance);
  lowestEl.className = `kpi-value ${
    metrics.lowestWithIncome.balance < 0
      ? 'negative'
      : metrics.lowestWithIncome.balance < metrics.safetyBuffer
      ? 'warning-text'
      : 'positive'
  }`;
  document.getElementById('kpiLowestSub').textContent =
    `On ${formatDateLabel(metrics.lowestWithIncome.date)} (Bills-only min: ${formatCurrency(metrics.lowestBillsOnly.balance)})`;

  renderBalanceChart(metrics);
  renderCategoryBreakdown(metrics);
}

function renderBalanceChart(metrics) {
  const svg = document.getElementById('balanceChart');
  const tooltip = document.getElementById('chartTooltip');
  const timeline = metrics.timeline;

  if (!timeline.length) {
    svg.innerHTML = '';
    return;
  }

  const W = 820;
  const H = 280;
  const pad = { top: 20, right: 20, bottom: 32, left: 66 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const values = [0, metrics.safetyBuffer];
  for (const pt of timeline) {
    values.push(pt.balanceWithIncome, pt.balanceBillsOnly);
  }
  let minVal = Math.min(...values);
  let maxVal = Math.max(...values);
  if (minVal === maxVal) {
    minVal -= 500;
    maxVal += 500;
  }
  const margin = (maxVal - minVal) * 0.1;
  minVal -= margin;
  maxVal += margin;

  const xAt = (idx) => pad.left + (timeline.length === 1 ? plotW / 2 : (idx / (timeline.length - 1)) * plotW);
  const yAt = (val) => pad.top + ((maxVal - val) / (maxVal - minVal)) * plotH;

  // Gridlines (5 ticks)
  let gridHtml = '';
  for (let i = 0; i <= 4; i += 1) {
    const val = minVal + ((maxVal - minVal) * i) / 4;
    const y = yAt(val).toFixed(1);
    gridHtml += `<line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="var(--border)" stroke-width="1" />`;
    gridHtml += `<text x="${pad.left - 8}" y="${Number(y) + 4}" text-anchor="end" font-size="11" fill="var(--text-muted)">${escapeHtml(formatCurrency(Math.round(val)))}</text>`;
  }

  // Zero line if in range
  if (minVal <= 0 && maxVal >= 0) {
    const y0 = yAt(0).toFixed(1);
    gridHtml += `<line x1="${pad.left}" y1="${y0}" x2="${W - pad.right}" y2="${y0}" stroke="var(--danger)" stroke-width="1.2" stroke-dasharray="3 3" opacity="0.7" />`;
  }

  // Safety buffer line
  const yBuf = yAt(metrics.safetyBuffer).toFixed(1);
  gridHtml += `<line x1="${pad.left}" y1="${yBuf}" x2="${W - pad.right}" y2="${yBuf}" stroke="var(--chart-buffer)" stroke-width="1.5" stroke-dasharray="6 4" />`;

  // X-axis labels (up to 6 evenly spaced)
  const labelCount = Math.min(6, timeline.length);
  for (let i = 0; i < labelCount; i += 1) {
    const idx = labelCount === 1 ? 0 : Math.round((i / (labelCount - 1)) * (timeline.length - 1));
    const x = xAt(idx).toFixed(1);
    gridHtml += `<text x="${x}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--text-muted)">${escapeHtml(formatDateLabel(timeline[idx].date))}</text>`;
  }

  const incomePts = timeline.map((pt, idx) => `${xAt(idx).toFixed(1)},${yAt(pt.balanceWithIncome).toFixed(1)}`);
  const billsPts = timeline.map((pt, idx) => `${xAt(idx).toFixed(1)},${yAt(pt.balanceBillsOnly).toFixed(1)}`);

  const areaPath = `M ${xAt(0).toFixed(1)},${yAt(minVal).toFixed(1)} L ${incomePts.join(' L ')} L ${xAt(timeline.length - 1).toFixed(1)},${yAt(minVal).toFixed(1)} Z`;

  // Event markers on days with bills/deposits
  let dotsHtml = '';
  timeline.forEach((pt, idx) => {
    const hasUnpaid = pt.events.some((e) => !e.isPaid);
    if (!hasUnpaid) return;
    const cx = xAt(idx).toFixed(1);
    const cy = yAt(pt.balanceWithIncome).toFixed(1);
    const fill = pt.balanceWithIncome < metrics.safetyBuffer ? 'var(--danger)' : 'var(--chart-income)';
    dotsHtml += `<circle cx="${cx}" cy="${cy}" r="4" fill="${fill}" stroke="var(--surface)" stroke-width="1.5" />`;
  });

  svg.innerHTML = `
    <defs>
      <linearGradient id="balAreaGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--chart-income)" stop-opacity="0.22" />
        <stop offset="100%" stop-color="var(--chart-income)" stop-opacity="0.01" />
      </linearGradient>
    </defs>
    ${gridHtml}
    <path d="${areaPath}" fill="url(#balAreaGrad)" />
    <polyline fill="none" stroke="var(--chart-bills)" stroke-width="2" stroke-dasharray="5 4" points="${billsPts.join(' ')}" />
    <polyline fill="none" stroke="var(--chart-income)" stroke-width="2.6" points="${incomePts.join(' ')}" />
    ${dotsHtml}
    <line id="hoverCrosshair" x1="0" y1="${pad.top}" x2="0" y2="${H - pad.bottom}" stroke="var(--text-muted)" stroke-width="1" stroke-dasharray="3 3" visibility="hidden" />
  `;

  const container = document.getElementById('chartContainer');
  svg.onmousemove = (e) => {
    const rect = svg.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const clampedX = Math.max(pad.left, Math.min(W - pad.right, relX));
    const ratio = timeline.length === 1 ? 0 : (clampedX - pad.left) / plotW;
    const idx = Math.max(0, Math.min(timeline.length - 1, Math.round(ratio * (timeline.length - 1))));
    const pt = timeline[idx];
    const snapX = xAt(idx);

    const crosshair = svg.getElementById('hoverCrosshair');
    if (crosshair) {
      crosshair.setAttribute('x1', snapX.toFixed(1));
      crosshair.setAttribute('x2', snapX.toFixed(1));
      crosshair.setAttribute('visibility', 'visible');
    }

    const eventsHtml = pt.events.length
      ? `<div class="chart-tooltip-events">${pt.events
          .map((ev) => {
            const sign = ev.type === 'income' ? '+' : '-';
            const paidTag = ev.isPaid ? ' (Paid)' : '';
            return `<div>${escapeHtml(ev.name)}: <strong>${sign}${formatCurrency(ev.amount)}</strong>${paidTag}</div>`;
          })
          .join('')}</div>`
      : '';

    tooltip.innerHTML = `
      <div class="chart-tooltip-date">${escapeHtml(formatDateLabel(pt.date))}</div>
      <div class="chart-tooltip-row"><span>With Deposits:</span><strong>${formatCurrency(pt.balanceWithIncome)}</strong></div>
      <div class="chart-tooltip-row"><span>Bills Only:</span><strong>${formatCurrency(pt.balanceBillsOnly)}</strong></div>
      ${eventsHtml}
    `;
    tooltip.classList.remove('hidden');

    const tipX = e.clientX - container.getBoundingClientRect().left;
    const tipY = e.clientY - container.getBoundingClientRect().top;
    const leftPos = tipX > container.clientWidth * 0.65 ? tipX - 210 : tipX + 14;
    tooltip.style.left = `${Math.max(8, leftPos)}px`;
    tooltip.style.top = `${Math.max(8, Math.min(container.clientHeight - 110, tipY - 20))}px`;
  };

  svg.onmouseleave = () => {
    tooltip.classList.add('hidden');
    const crosshair = svg.getElementById('hoverCrosshair');
    if (crosshair) crosshair.setAttribute('visibility', 'hidden');
  };
}

function renderCategoryBreakdown(metrics) {
  document.getElementById('monthlyBaselineLabel').textContent = formatCurrency(metrics.monthlyBaselineExpenses);
  const container = document.getElementById('categoryBreakdownList');
  const rows = metrics.categoryBreakdown;

  if (!rows.length) {
    container.innerHTML = '<div class="empty-state">Add bills to see category totals.</div>';
    return;
  }

  const maxVal = Math.max(...rows.map((r) => Math.max(r.windowUnpaidAmount, r.monthlyAmount)), 1);
  container.innerHTML = rows
    .map((r) => {
      const pct = Math.max(4, Math.round((Math.max(r.windowUnpaidAmount, r.monthlyAmount) / maxVal) * 100));
      return `
        <div class="category-row">
          <div class="category-row-top">
            <span class="category-name"><i class="cat-dot" style="background:${r.color}"></i>${escapeHtml(r.label)}</span>
            <span class="category-amounts"><strong>${formatCurrency(r.windowUnpaidAmount)}</strong> due <span>/ ${formatCurrency(r.monthlyAmount)} mo</span></span>
          </div>
          <div class="cat-bar-track">
            <div class="cat-bar-fill" style="width:${pct}%; background:${r.color}"></div>
          </div>
        </div>
      `;
    })
    .join('');
}

function buildOccurrenceRunningBalances(metrics) {
  const balMap = new Map();
  let withDeposits = roundCurrency(metrics.checkingBalance - metrics.overdueAmount);
  let billsOnly = roundCurrency(metrics.checkingBalance - metrics.overdueAmount);

  for (const occ of metrics.windowOccurrences) {
    if (occ.date < metrics.referenceDateKey) {
      balMap.set(occ.occurrenceId, { withDeposits: null, billsOnly: null, overdue: !occ.isPaid && occ.type === 'expense' });
      continue;
    }
    if (!occ.isPaid) {
      if (occ.type === 'income') {
        withDeposits = roundCurrency(withDeposits + occ.amount);
      } else {
        withDeposits = roundCurrency(withDeposits - occ.amount);
        billsOnly = roundCurrency(billsOnly - occ.amount);
      }
    }
    balMap.set(occ.occurrenceId, { withDeposits, billsOnly, overdue: false });
  }
  return balMap;
}

function renderScheduleTable(metrics) {
  const tbody = document.getElementById('scheduleTableBody');
  const emptyState = document.getElementById('scheduleEmptyState');
  const runningMap = buildOccurrenceRunningBalances(metrics);
  const query = ui.searchQuery.trim().toLowerCase();

  const filtered = metrics.windowOccurrences.filter((occ) => {
    if (ui.typeFilter === 'expense' && occ.type !== 'expense') return false;
    if (ui.typeFilter === 'unpaid' && (occ.type !== 'expense' || occ.isPaid)) return false;
    if (ui.typeFilter === 'income' && occ.type !== 'income') return false;
    if (ui.categoryFilter !== 'all' && occ.category !== ui.categoryFilter) return false;
    if (query) {
      const hay = `${occ.name} ${occ.notes} ${CATEGORY_META[occ.category]?.label || ''}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    tbody.innerHTML = '';
    emptyState.classList.remove('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  tbody.innerHTML = filtered
    .map((occ) => {
      const catMeta = CATEGORY_META[occ.category] || CATEGORY_META.other;
      const run = runningMap.get(occ.occurrenceId) || {};
      const isOverdue = Boolean(run.overdue);
      const rowClasses = [occ.isPaid ? 'is-paid' : '', isOverdue ? 'is-overdue' : ''].filter(Boolean).join(' ');
      const paidLabel = occ.type === 'income' ? (occ.isPaid ? '✓ Received' : 'Mark Received') : occ.isPaid ? '✓ Paid' : 'Mark Paid';

      const balIncomeStr = run.withDeposits == null ? '—' : formatCurrency(run.withDeposits);
      const balBillsStr = run.billsOnly == null ? '—' : formatCurrency(run.billsOnly);
      const balIncomeClass =
        run.withDeposits == null ? '' : run.withDeposits < 0 ? 'negative' : run.withDeposits < metrics.safetyBuffer ? 'warning-text' : '';
      const balBillsClass =
        run.billsOnly == null ? '' : run.billsOnly < 0 ? 'negative' : run.billsOnly < metrics.safetyBuffer ? 'warning-text' : '';

      return `
        <tr class="${rowClasses}" data-item-id="${escapeHtml(occ.itemId)}" data-date="${occ.date}" data-month="${occ.monthKey}">
          <td>
            <button type="button" class="paid-toggle-btn ${occ.isPaid ? 'checked' : ''}" data-action="toggle-paid">
              ${paidLabel}
            </button>
          </td>
          <td class="date-cell">
            ${escapeHtml(formatDateLabel(occ.date))}
            <span class="date-rel">${escapeHtml(formatRelativeDays(occ.date, metrics.referenceDateKey))}</span>
          </td>
          <td>
            <div class="bill-title-wrap">
              <div class="bill-name-row">
                <span class="bill-name">${escapeHtml(occ.name)}</span>
                ${occ.autopay ? '<span class="badge-mini autopay">Autopay</span>' : ''}
                ${occ.isMonthOverride ? `<span class="badge-mini month-ov">Edited ${escapeHtml(formatMonthLabel(occ.monthKey, true))}</span>` : ''}
                ${isOverdue ? '<span class="badge-mini overdue">Overdue</span>' : ''}
              </div>
              ${occ.notes ? `<span class="bill-notes">${escapeHtml(occ.notes)}</span>` : ''}
            </div>
          </td>
          <td>
            <span class="cat-badge"><i class="cat-dot" style="background:${catMeta.color}"></i>${escapeHtml(catMeta.label)}</span>
          </td>
          <td class="num-col">
            <div class="inline-amount-cell">
              ${occ.isMonthOverride ? `<button type="button" class="reset-inline-btn" data-action="reset-month-override" title="Revert to default (${formatCurrency(occ.defaultAmount)})">↺</button>` : ''}
              <div class="inline-amount-wrap">
                <span>${occ.type === 'income' ? '+$' : '-$'}</span>
                <input class="inline-amount-input" type="number" step="0.01" min="0" value="${occ.amount}" data-action="inline-amount" aria-label="Edit amount for ${escapeHtml(occ.name)} in ${occ.monthKey}" />
              </div>
            </div>
          </td>
          <td class="num-col ${balIncomeClass}"><strong>${balIncomeStr}</strong></td>
          <td class="num-col ${balBillsClass}">${balBillsStr}</td>
          <td class="actions-col">
            <button type="button" class="btn btn-sm btn-ghost" data-action="edit-item">Edit</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

function renderCalendar(metrics) {
  const todayKey = getTodayDateKey();
  const todayParts = parseDateKey(todayKey);
  if (ui.calendarYear == null) ui.calendarYear = todayParts.year;
  if (ui.calendarMonth == null) ui.calendarMonth = todayParts.month;

  const year = ui.calendarYear;
  const month = ui.calendarMonth;
  document.getElementById('calendarMonthLabel').textContent = MONTH_YEAR.format(new Date(Date.UTC(year, month - 1, 1)));

  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const totalMonthDays = daysInMonth(year, month);
  const gridCells = [];

  // Leading days from previous month
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const prevDays = daysInMonth(prevYear, prevMonth);
  for (let i = firstWeekday - 1; i >= 0; i -= 1) {
    gridCells.push({ dateKey: toDateKey(prevYear, prevMonth, prevDays - i), day: prevDays - i, outside: true });
  }

  for (let d = 1; d <= totalMonthDays; d += 1) {
    gridCells.push({ dateKey: toDateKey(year, month, d), day: d, outside: false });
  }

  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  let trailingDay = 1;
  while (gridCells.length % 7 !== 0) {
    gridCells.push({ dateKey: toDateKey(nextYear, nextMonth, trailingDay), day: trailingDay, outside: true });
    trailingDay += 1;
  }

  const startKey = gridCells[0].dateKey;
  const endKey = gridCells[gridCells.length - 1].dateKey;
  const occs = generateOccurrences(appState.items, startKey, endKey);

  const occByDate = new Map();
  for (const occ of occs) {
    if (!occByDate.has(occ.date)) occByDate.set(occ.date, []);
    occByDate.get(occ.date).push(occ);
  }

  const timelineBalMap = new Map();
  for (const pt of metrics.timeline) {
    timelineBalMap.set(pt.date, pt.balanceWithIncome);
  }

  const gridEl = document.getElementById('calendarGrid');
  gridEl.innerHTML = gridCells
    .map((cell) => {
      const dayEvents = occByDate.get(cell.dateKey) || [];
      const projBal = timelineBalMap.get(cell.dateKey);
      const isToday = cell.dateKey === todayKey;
      const balPill =
        projBal != null && dayEvents.length
          ? `<span class="cal-bal-pill ${projBal < metrics.safetyBuffer ? 'danger' : ''}">${formatCurrency(projBal)}</span>`
          : '';

      const chips = dayEvents
        .map((ev) => {
          const sign = ev.type === 'income' ? '+' : '-';
          const cls = [ev.type === 'income' ? 'income' : '', ev.isPaid ? 'paid' : ''].filter(Boolean).join(' ');
          return `
            <button type="button" class="cal-event-chip ${cls}" data-action="edit-item" data-item-id="${escapeHtml(ev.itemId)}" data-month="${ev.monthKey}" title="${escapeHtml(ev.name)} (${sign}${formatCurrency(ev.amount)})">
              <span class="cal-event-name">${escapeHtml(ev.name)}</span>
              <span class="cal-event-amt">${sign}${formatCurrency(ev.amount)}</span>
            </button>
          `;
        })
        .join('');

      return `
        <div class="cal-cell ${cell.outside ? 'outside' : ''} ${isToday ? 'today' : ''}">
          <div class="cal-cell-top">
            <span>${cell.day}</span>
            ${balPill}
          </div>
          <div class="cal-events">${chips}</div>
        </div>
      `;
    })
    .join('');
}

function renderRulesTable() {
  const tbody = document.getElementById('rulesTableBody');
  const emptyState = document.getElementById('rulesEmptyState');
  const items = [...(appState.items || [])].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'expense' ? -1 : 1;
    return (a.dueDay || 32) - (b.dueDay || 32);
  });

  if (!items.length) {
    tbody.innerHTML = '';
    emptyState.classList.remove('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  tbody.innerHTML = items
    .map((item) => {
      const catMeta = CATEGORY_META[item.category] || CATEGORY_META.other;
      const freqLabel = FREQUENCY_META[item.frequency]?.label || item.frequency;
      const scheduleDesc =
        item.frequency === 'monthly' || item.frequency === 'quarterly' || item.frequency === 'annual'
          ? `${freqLabel} · ${ordinalDay(item.dueDay || 1)}`
          : `${freqLabel}${item.anchorDate ? ` · ${formatDateLabel(item.anchorDate)}` : ''}`;

      return `
        <tr data-item-id="${escapeHtml(item.id)}" class="${item.active === false ? 'is-paid' : ''}">
          <td>
            <input type="checkbox" data-action="toggle-active" ${item.active !== false ? 'checked' : ''} aria-label="Toggle active for ${escapeHtml(item.name)}" />
          </td>
          <td>
            <div class="bill-title-wrap">
              <span class="bill-name">${escapeHtml(item.name)}</span>
              ${item.notes ? `<span class="bill-notes">${escapeHtml(item.notes)}</span>` : ''}
            </div>
          </td>
          <td>${item.type === 'income' ? '<span class="positive">Deposit</span>' : 'Bill'}</td>
          <td><span class="cat-badge"><i class="cat-dot" style="background:${catMeta.color}"></i>${escapeHtml(catMeta.label)}</span></td>
          <td>${escapeHtml(scheduleDesc)}</td>
          <td class="num-col"><strong>${formatCurrency(item.amount)}</strong></td>
          <td>${item.autopay ? 'Yes' : 'Manual'}</td>
          <td class="actions-col">
            <button type="button" class="btn btn-sm btn-ghost" data-action="edit-item">Edit</button>
            <button type="button" class="btn btn-sm btn-danger-outline" data-action="delete-item">Delete</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

function ensureBudgetPlan() {
  if (!appState.monthlyBudgetPlan || typeof appState.monthlyBudgetPlan !== 'object') {
    appState.monthlyBudgetPlan = createDefaultBudgetPlan();
  }
  if (!Array.isArray(appState.monthlyBudgetPlan.items)) {
    appState.monthlyBudgetPlan.items = [];
  }
  if (!appState.monthlyBudgetPlan.monthlyIncomeTargets || typeof appState.monthlyBudgetPlan.monthlyIncomeTargets !== 'object') {
    appState.monthlyBudgetPlan.monthlyIncomeTargets = {};
  }
  return appState.monthlyBudgetPlan;
}

function renderBudgets({ skipBudgetTable = false } = {}) {
  const plan = ensureBudgetPlan();
  const monthKey = ui.budgetMonthKey;
  document.getElementById('budgetMonthInput').value = monthKey;

  const bm = computeMonthlyBudgetMetrics(plan, monthKey);

  const incomeInput = document.getElementById('budgetIncomeTargetInput');
  if (document.activeElement !== incomeInput) {
    incomeInput.value = bm.incomeTarget;
  }
  document.getElementById('budgetAllocationSub').textContent = `${bm.allocationPct}% of income planned`;
  document.getElementById('budgetTotalPlanned').textContent = formatCurrency(bm.totalPlanned);

  const unallocEl = document.getElementById('budgetUnallocatedSub');
  unallocEl.textContent =
    bm.unallocatedIncome >= 0
      ? `${formatCurrency(bm.unallocatedIncome)} unallocated`
      : `Over income target by ${formatCurrency(Math.abs(bm.unallocatedIncome))}`;
  unallocEl.className = `kpi-sub ${bm.unallocatedIncome < 0 ? 'negative' : ''}`;

  document.getElementById('budgetTotalActual').textContent = formatCurrency(bm.totalActual);
  const overallBar = document.getElementById('budgetOverallBar');
  overallBar.style.width = `${Math.min(100, bm.overallPctUsed)}%`;
  overallBar.className = `progress-fill ${bm.overallPctUsed > 100 ? 'danger' : bm.overallPctUsed >= 85 ? 'warning' : ''}`;

  const remEl = document.getElementById('budgetTotalRemaining');
  remEl.textContent = formatCurrency(bm.totalRemaining);
  remEl.className = `kpi-value ${bm.totalRemaining < 0 ? 'negative' : 'positive'}`;
  document.getElementById('budgetOverallPctSub').textContent = `${bm.overallPctUsed}% of planned budget used`;

  // Category visual bars
  const barsEl = document.getElementById('budgetCategoryBars');
  barsEl.innerHTML = bm.categoryBreakdown
    .map((c) => {
      const fillClass = c.pctUsed > 100 ? 'danger' : c.pctUsed >= 85 ? 'warning' : '';
      return `
        <div class="budget-cat-card">
          <div class="budget-cat-top">
            <span class="category-name"><i class="cat-dot" style="background:${c.color}"></i>${escapeHtml(c.label)}</span>
            <strong>${c.pctUsed}%</strong>
          </div>
          <div class="budget-cat-nums">
            ${formatCurrency(c.actual)} / ${formatCurrency(c.planned)}
          </div>
          <div class="progress-track">
            <div class="progress-fill ${fillClass}" style="width:${Math.min(100, c.pctUsed)}%"></div>
          </div>
        </div>
      `;
    })
    .join('');

  if (skipBudgetTable) return;

  const tbody = document.getElementById('budgetTableBody');
  const emptyState = document.getElementById('budgetEmptyState');
  const query = ui.budgetSearchQuery.trim().toLowerCase();

  const filtered = bm.items.filter((item) => {
    if (ui.budgetCategoryFilter !== 'all' && item.category !== ui.budgetCategoryFilter) return false;
    if (query) {
      const catLabel = BUDGET_CATEGORY_META[item.category]?.label || '';
      const hay = `${item.name} ${item.notes} ${catLabel}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    tbody.innerHTML = '';
    emptyState.classList.remove('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  tbody.innerHTML = filtered
    .map((item) => {
      const catMeta = BUDGET_CATEGORY_META[item.category] || BUDGET_CATEGORY_META.other;
      const statusBadge =
        item.status === 'paused'
          ? '<span class="badge-mini">Paused</span>'
          : item.status === 'over'
          ? `<span class="badge-mini overdue">Over ${formatCurrency(Math.abs(item.remaining))}</span>`
          : item.status === 'near'
          ? `<span class="badge-mini month-ov">${item.pctUsed}% Used</span>`
          : `<span class="badge-mini saved">${item.pctUsed}% Used</span>`;

      const remClass = item.remaining < 0 ? 'negative' : 'positive';

      return `
        <tr data-budget-id="${escapeHtml(item.id)}" class="${!item.active ? 'is-paid' : ''}">
          <td>
            <input type="checkbox" data-budget-action="toggle-active" ${item.active ? 'checked' : ''} aria-label="Toggle active for ${escapeHtml(item.name)}" />
          </td>
          <td>
            <div class="bill-title-wrap">
              <div class="bill-name-row">
                <span class="bill-name">${escapeHtml(item.name)}</span>
                ${item.isMonthPlannedOverride ? `<span class="badge-mini month-ov">Edited ${escapeHtml(formatMonthLabel(monthKey, true))}</span>` : ''}
              </div>
              ${item.notes ? `<span class="bill-notes">${escapeHtml(item.notes)}</span>` : ''}
            </div>
          </td>
          <td>
            <span class="cat-badge"><i class="cat-dot" style="background:${catMeta.color}"></i>${escapeHtml(catMeta.label)}</span>
          </td>
          <td class="num-col">
            <div class="inline-amount-cell">
              ${item.isMonthPlannedOverride ? `<button type="button" class="reset-inline-btn" data-budget-action="reset-month-planned" title="Revert planned budget to default (${formatCurrency(item.defaultPlannedAmount)})">↺</button>` : ''}
              <div class="inline-amount-wrap">
                <span>$</span>
                <input class="inline-amount-input" type="number" step="0.01" min="0" value="${item.plannedAmount}" data-budget-action="inline-planned" aria-label="Planned amount for ${escapeHtml(item.name)}" />
              </div>
            </div>
          </td>
          <td class="num-col">
            <div class="inline-amount-wrap">
              <span>$</span>
              <input class="inline-amount-input" type="number" step="0.01" min="0" value="${item.actualAmount}" data-budget-action="inline-actual" aria-label="Actual spent for ${escapeHtml(item.name)}" />
            </div>
          </td>
          <td class="num-col ${remClass}"><strong>${formatCurrency(item.remaining)}</strong></td>
          <td>${statusBadge}</td>
          <td class="actions-col">
            <button type="button" class="btn btn-sm btn-ghost" data-budget-action="edit-budget">Edit</button>
            <button type="button" class="btn btn-sm btn-danger-outline" data-budget-action="delete-budget">Delete</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

function openBudgetModal(item = null) {
  const dialog = document.getElementById('budgetModal');
  const form = document.getElementById('budgetForm');
  form.reset();

  const deleteBtn = document.getElementById('deleteBudgetModalBtn');
  document.getElementById('budgetQuickTemplates').classList.toggle('hidden', Boolean(item));

  if (item) {
    document.getElementById('budgetModalTitle').textContent = 'Edit Budget Item';
    document.getElementById('budgetItemIdField').value = item.id;
    document.getElementById('budgetNameField').value = item.name;
    document.getElementById('budgetCategoryField').value = item.category;
    document.getElementById('budgetPlannedField').value = item.plannedAmount;
    document.getElementById('budgetNotesField').value = item.notes || '';
    document.getElementById('budgetActiveField').checked = item.active !== false;
    deleteBtn.classList.remove('hidden');
  } else {
    document.getElementById('budgetModalTitle').textContent = 'Add Monthly Budget Item';
    document.getElementById('budgetItemIdField').value = '';
    document.getElementById('budgetCategoryField').value = 'grocery';
    document.getElementById('budgetPlannedField').value = 500;
    document.getElementById('budgetActiveField').checked = true;
    deleteBtn.classList.add('hidden');
  }

  dialog.showModal();
}

function renderAll({ skipScheduleTable = false, skipBudgetTable = false } = {}) {
  const todayKey = getTodayDateKey();
  const monthCtx = getSelectedMonthContext();
  const metrics = computeDashboardMetrics(
    appState,
    monthCtx.isCurrentMonth ? todayKey : monthCtx.bounds.startDateKey,
    monthCtx.isCurrentMonth ? ui.horizon : 'full_month',
    {
      overrideBounds: monthCtx.bounds,
      overrideCheckingBalance: monthCtx.checkingBalance,
      overrideSafetyBuffer: monthCtx.safetyBuffer,
    }
  );
  renderMonthPlanner(monthCtx);
  renderSummaryAndAnalytics(metrics, monthCtx);
  if (!skipScheduleTable) {
    renderScheduleTable(metrics);
  }
  renderCalendar(metrics);
  renderRulesTable();
  renderBudgets({ skipBudgetTable });
}

function toggleOccurrencePaid(itemId, dateKey) {
  const item = appState.items.find((i) => i.id === itemId);
  if (!item) return;

  const monthKey = toMonthKey(dateKey);
  const monthOv = item.monthlyOverrides?.[monthKey];
  const resolvedAmount = monthOv && monthOv.amount != null ? Number(monthOv.amount) : Number(item.amount) || 0;

  const paid = new Set(item.paidOccurrences || []);
  const markingPaid = !paid.has(dateKey);

  if (markingPaid) {
    paid.add(dateKey);
  } else {
    paid.delete(dateKey);
  }
  item.paidOccurrences = Array.from(paid);

  if (ui.autoAdjustBalance) {
    const ctx = getSelectedMonthContext();
    const delta = item.type === 'income' ? resolvedAmount : -resolvedAmount;
    const nextBal = roundCurrency(ctx.checkingBalance + (markingPaid ? delta : -delta));
    saveCurrentBalanceForSelectedMonth(nextBal, ctx.safetyBuffer);
  }

  appState.isDemoData = false;
  renderAll();
  scheduleSave();
}

function updateFrequencyFieldsVisibility() {
  const freq = document.getElementById('itemFrequencyField').value;
  const dueDayGroup = document.getElementById('dueDayGroup');
  const anchorGroup = document.getElementById('anchorDateGroup');
  const anchorLabel = document.getElementById('anchorDateLabel');

  const usesDayOfMonth = freq === 'monthly' || freq === 'quarterly' || freq === 'annual';
  dueDayGroup.classList.toggle('hidden', !usesDayOfMonth);

  if (freq === 'monthly') {
    anchorGroup.classList.add('hidden');
  } else {
    anchorGroup.classList.remove('hidden');
    anchorLabel.textContent = freq === 'one_time' ? 'Due Date' : 'Next / Anchor Date';
  }
}

function populateModalFieldsForScope(item, scope, monthKey) {
  const monthOv = monthKey ? item.monthlyOverrides?.[monthKey] : null;
  const isMonthScope = scope === 'month' && Boolean(monthKey);

  document.getElementById('scopeMonthBtn').classList.toggle('active', isMonthScope);
  document.getElementById('scopeDefaultBtn').classList.toggle('active', !isMonthScope);
  document.getElementById('itemActiveWrap').classList.toggle('hidden', isMonthScope);
  document.getElementById('itemSkipMonthWrap').classList.toggle('hidden', !isMonthScope);

  // Keep all fields editable so users can freely update frequency, category, name, or type anytime
  document.getElementById('itemTypeField').disabled = false;
  document.getElementById('itemCategoryField').disabled = false;
  document.getElementById('itemNameField').disabled = false;
  document.getElementById('itemFrequencyField').disabled = false;

  if (isMonthScope) {
    document.getElementById('itemAmountField').value =
      monthOv && monthOv.amount != null ? monthOv.amount : item.amount;
    document.getElementById('itemDueDayField').value =
      monthOv && monthOv.dueDay != null ? monthOv.dueDay : item.dueDay || 1;
    document.getElementById('itemNotesField').value =
      monthOv && typeof monthOv.notes === 'string' ? monthOv.notes : item.notes || '';
    document.getElementById('itemAutopayField').checked =
      monthOv && typeof monthOv.autopay === 'boolean' ? monthOv.autopay : Boolean(item.autopay);
    document.getElementById('itemSkipMonthField').checked = Boolean(monthOv?.skipped);
  } else {
    document.getElementById('itemAmountField').value = item.amount;
    document.getElementById('itemDueDayField').value = item.dueDay || 1;
    document.getElementById('itemNotesField').value = item.notes || '';
    document.getElementById('itemAutopayField').checked = Boolean(item.autopay);
    document.getElementById('itemActiveField').checked = item.active !== false;
  }

  updateFrequencyFieldsVisibility();
}

function openItemModal(item = null, { monthKey = null } = {}) {
  const dialog = document.getElementById('itemModal');
  const form = document.getElementById('itemForm');
  form.reset();

  const deleteBtn = document.getElementById('deleteItemModalBtn');
  const scopeBar = document.getElementById('editScopeBar');
  document.getElementById('quickTemplates').classList.toggle('hidden', Boolean(item));

  if (item) {
    document.getElementById('modalTitle').textContent = 'Edit Bill or Deposit';
    document.getElementById('itemIdField').value = item.id;
    document.getElementById('itemEditMonthField').value = monthKey || '';
    document.getElementById('itemTypeField').value = item.type;
    document.getElementById('itemCategoryField').value = item.category;
    document.getElementById('itemNameField').value = item.name;
    document.getElementById('itemFrequencyField').value = item.frequency;
    document.getElementById('itemAnchorDateField').value = item.anchorDate || getTodayDateKey();

    if (monthKey) {
      scopeBar.classList.remove('hidden');
      document.getElementById('scopeMonthBtn').textContent = `This month only (${formatMonthLabel(monthKey, true)})`;
      ui.modalEditScope = 'month';
    } else {
      scopeBar.classList.add('hidden');
      ui.modalEditScope = 'default';
    }

    populateModalFieldsForScope(item, ui.modalEditScope, monthKey);
    deleteBtn.classList.remove('hidden');
  } else {
    document.getElementById('modalTitle').textContent = 'Add Bill or Deposit';
    document.getElementById('itemIdField').value = '';
    document.getElementById('itemEditMonthField').value = '';
    scopeBar.classList.add('hidden');
    ui.modalEditScope = 'default';
    document.getElementById('itemTypeField').disabled = false;
    document.getElementById('itemCategoryField').disabled = false;
    document.getElementById('itemNameField').disabled = false;
    document.getElementById('itemFrequencyField').disabled = false;
    document.getElementById('itemActiveWrap').classList.remove('hidden');
    document.getElementById('itemSkipMonthWrap').classList.add('hidden');

    document.getElementById('itemTypeField').value = 'expense';
    document.getElementById('itemCategoryField').value = 'credit_card';
    document.getElementById('itemFrequencyField').value = 'monthly';
    document.getElementById('itemDueDayField').value = 11;
    document.getElementById('itemAnchorDateField').value = getTodayDateKey();
    document.getElementById('itemAutopayField').checked = true;
    document.getElementById('itemActiveField').checked = true;
    deleteBtn.classList.add('hidden');
  }

  updateFrequencyFieldsVisibility();
  dialog.showModal();
}

function applyTemplate(templateKey) {
  const presets = {
    credit_card: { type: 'expense', category: 'credit_card', name: 'Credit Card Statement', amount: 1000, dueDay: 11, frequency: 'monthly' },
    home: { type: 'expense', category: 'home', name: 'Home / Mortgage Payment', amount: 2150, dueDay: 1, frequency: 'monthly' },
    hoa: { type: 'expense', category: 'hoa', name: 'HOA Dues', amount: 185, dueDay: 5, frequency: 'monthly' },
    utilities: { type: 'expense', category: 'utilities', name: 'Electric / Water Utility', amount: 160, dueDay: 18, frequency: 'monthly' },
    income: { type: 'income', category: 'income', name: 'Paycheck Direct Deposit', amount: 3000, dueDay: 15, frequency: 'monthly' },
  };
  const p = presets[templateKey];
  if (!p) return;
  document.getElementById('itemTypeField').value = p.type;
  document.getElementById('itemCategoryField').value = p.category;
  document.getElementById('itemNameField').value = p.name;
  document.getElementById('itemAmountField').value = p.amount;
  document.getElementById('itemFrequencyField').value = p.frequency;
  document.getElementById('itemDueDayField').value = p.dueDay;
  updateFrequencyFieldsVisibility();
}

function initTheme() {
  const saved = localStorage.getItem('bank_dashboard_theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
}

function wireEvents() {
  // Month Planner controls
  document.getElementById('monthPickerInput').addEventListener('change', (e) => {
    if (!e.target.value) return;
    selectMonth(e.target.value);
    renderAll();
  });

  document.getElementById('prevMonthPlanBtn').addEventListener('click', () => {
    selectMonth(shiftMonthKey(ui.selectedMonthKey, -1));
    renderAll();
  });

  document.getElementById('nextMonthPlanBtn').addEventListener('click', () => {
    selectMonth(shiftMonthKey(ui.selectedMonthKey, 1));
    renderAll();
  });

  document.getElementById('currentMonthPlanBtn').addEventListener('click', () => {
    const cur = toMonthKey(getTodayDateKey());
    ui.stripStartMonthKey = cur;
    selectMonth(cur);
    renderAll();
  });

  document.getElementById('monthlyCardsStrip').addEventListener('click', (e) => {
    const card = e.target.closest('[data-select-month]');
    if (!card) return;
    selectMonth(card.dataset.selectMonth);
    renderAll();
  });

  document.getElementById('saveMonthPlanBtn').addEventListener('click', () => {
    const ctx = getSelectedMonthContext();
    saveCurrentBalanceForSelectedMonth(ctx.checkingBalance, ctx.safetyBuffer);
    appState.isDemoData = false;
    renderAll();
    scheduleSave(true);
  });

  document.getElementById('useCarryoverBtn').addEventListener('click', () => {
    if (appState.monthlySnapshots?.[ui.selectedMonthKey]) {
      delete appState.monthlySnapshots[ui.selectedMonthKey];
    }
    renderAll();
    scheduleSave(true);
  });

  document.getElementById('copyPrevMonthBtn').addEventListener('click', () => {
    const targetMonth = ui.selectedMonthKey;
    const prevMonth = shiftMonthKey(targetMonth, -1);
    let copied = 0;

    for (const item of appState.items) {
      const prevOv = item.monthlyOverrides?.[prevMonth];
      if (!prevOv) continue;
      if (!item.monthlyOverrides) item.monthlyOverrides = {};
      item.monthlyOverrides[targetMonth] = { ...prevOv };
      copied += 1;
    }

    if (copied === 0) {
      setSaveStatus(`No custom edits in ${formatMonthLabel(prevMonth, true)}`);
      return;
    }
    appState.isDemoData = false;
    renderAll();
    scheduleSave(true);
  });

  // Horizon buttons
  document.querySelectorAll('.horizon-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.horizon-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ui.horizon = btn.dataset.horizon;
      renderAll();
    });
  });

  // Checking balance & buffer inputs (saved per selected month!)
  document.getElementById('checkingBalanceInput').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    if (!Number.isFinite(val)) return;
    saveCurrentBalanceForSelectedMonth(val, null);
    appState.isDemoData = false;
    renderAll();
    scheduleSave();
  });

  document.getElementById('safetyBufferInput').addEventListener('input', (e) => {
    const val = Math.max(0, Number(e.target.value) || 0);
    saveCurrentBalanceForSelectedMonth(null, val);
    appState.isDemoData = false;
    renderAll();
    scheduleSave();
  });

  document.querySelectorAll('[data-adjust]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.adjust) || 0;
      const ctx = getSelectedMonthContext();
      saveCurrentBalanceForSelectedMonth(roundCurrency(ctx.checkingBalance + delta), null);
      appState.isDemoData = false;
      renderAll();
      scheduleSave();
    });
  });

  // Account rename
  document.getElementById('accountNameBtn').addEventListener('click', () => {
    const next = prompt('Account label:', appState.accountName || 'Primary Checking');
    if (next && next.trim()) {
      appState.accountName = next.trim().slice(0, 80);
      renderAll();
      scheduleSave(true);
    }
  });

  // Demo banner
  document.getElementById('dismissDemoBtn').addEventListener('click', () => {
    appState.isDemoData = false;
    renderAll();
    scheduleSave(true);
  });

  document.getElementById('clearDemoBtn').addEventListener('click', async () => {
    const res = await fetch('/api/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'blank' }),
    });
    appState = await res.json();
    renderAll();
    setSaveStatus('Saved');
  });

  document.getElementById('restoreDemoBtn').addEventListener('click', async () => {
    if (!confirm('Replace current items with sample credit card, mortgage, HOA, and utility schedule?')) return;
    const res = await fetch('/api/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'demo' }),
    });
    appState = await res.json();
    renderAll();
    setSaveStatus('Saved');
  });

  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
      });
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');
      ui.activeTab = btn.dataset.tab;
      document.getElementById(`tab-${ui.activeTab}`).classList.add('active');
    });
  });

  // Auto-adjust balance toggle & Reset paid flags
  document.getElementById('autoAdjustBalanceToggle').addEventListener('change', (e) => {
    ui.autoAdjustBalance = e.target.checked;
  });

  document.getElementById('resetCyclePaidBtn').addEventListener('click', () => {
    const todayKey = getTodayDateKey();
    const monthCtx = getSelectedMonthContext();
    const metrics = computeDashboardMetrics(
      appState,
      monthCtx.isCurrentMonth ? todayKey : monthCtx.bounds.startDateKey,
      monthCtx.isCurrentMonth ? ui.horizon : 'full_month',
      { overrideBounds: monthCtx.bounds }
    );
    const windowIds = new Set(metrics.windowOccurrences.map((o) => o.occurrenceId));
    for (const item of appState.items) {
      if (!Array.isArray(item.paidOccurrences)) continue;
      item.paidOccurrences = item.paidOccurrences.filter((d) => !windowIds.has(`${item.id}::${d}`));
    }
    renderAll();
    scheduleSave(true);
  });

  // Filters
  document.querySelectorAll('#typeFilterPills .filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#typeFilterPills .filter-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ui.typeFilter = btn.dataset.typeFilter;
      renderAll();
    });
  });

  document.getElementById('categoryFilterSelect').addEventListener('change', (e) => {
    ui.categoryFilter = e.target.value;
    renderAll();
  });

  document.getElementById('searchInput').addEventListener('input', (e) => {
    ui.searchQuery = e.target.value;
    renderAll();
  });

  // Schedule table delegation (inline edits save for THAT occurrence's month!)
  const scheduleBody = document.getElementById('scheduleTableBody');
  scheduleBody.addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-item-id]');
    if (!row) return;
    const itemId = row.dataset.itemId;
    const dateKey = row.dataset.date;
    const monthKey = row.dataset.month;
    const actionBtn = e.target.closest('[data-action]');
    if (!actionBtn) return;

    if (actionBtn.dataset.action === 'toggle-paid') {
      toggleOccurrencePaid(itemId, dateKey);
    } else if (actionBtn.dataset.action === 'edit-item') {
      const item = appState.items.find((i) => i.id === itemId);
      if (item) openItemModal(item, { monthKey });
    } else if (actionBtn.dataset.action === 'reset-month-override') {
      const item = appState.items.find((i) => i.id === itemId);
      if (item?.monthlyOverrides?.[monthKey]) {
        delete item.monthlyOverrides[monthKey];
        appState.isDemoData = false;
        renderAll();
        scheduleSave(true);
      }
    }
  });

  scheduleBody.addEventListener('input', (e) => {
    if (e.target.dataset.action !== 'inline-amount') return;
    const row = e.target.closest('tr[data-item-id]');
    const item = appState.items.find((i) => i.id === row?.dataset.itemId);
    const monthKey = row?.dataset.month;
    const nextVal = Number(e.target.value);
    if (!item || !monthKey || !Number.isFinite(nextVal) || nextVal < 0) return;

    if (!item.monthlyOverrides) item.monthlyOverrides = {};
    item.monthlyOverrides[monthKey] = {
      ...(item.monthlyOverrides[monthKey] || {}),
      amount: roundCurrency(nextVal),
    };
    appState.isDemoData = false;
    renderAll({ skipScheduleTable: true });
    scheduleSave();
  });

  scheduleBody.addEventListener('change', (e) => {
    if (e.target.dataset.action === 'inline-amount') {
      renderAll();
    }
  });

  // Calendar controls & chip clicks
  document.getElementById('calPrevMonthBtn').addEventListener('click', () => {
    ui.calendarMonth -= 1;
    if (ui.calendarMonth < 1) {
      ui.calendarMonth = 12;
      ui.calendarYear -= 1;
    }
    renderAll();
  });

  document.getElementById('calNextMonthBtn').addEventListener('click', () => {
    ui.calendarMonth += 1;
    if (ui.calendarMonth > 12) {
      ui.calendarMonth = 1;
      ui.calendarYear += 1;
    }
    renderAll();
  });

  document.getElementById('calTodayBtn').addEventListener('click', () => {
    const now = parseDateKey(getTodayDateKey());
    ui.calendarYear = now.year;
    ui.calendarMonth = now.month;
    renderAll();
  });

  document.getElementById('calendarGrid').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-action="edit-item"]');
    if (!chip) return;
    const item = appState.items.find((i) => i.id === chip.dataset.itemId);
    if (item) openItemModal(item, { monthKey: chip.dataset.month || null });
  });

  // Rules table delegation
  const rulesBody = document.getElementById('rulesTableBody');
  rulesBody.addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-item-id]');
    if (!row) return;
    const itemId = row.dataset.itemId;
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'edit-item') {
      const item = appState.items.find((i) => i.id === itemId);
      if (item) openItemModal(item);
    } else if (action === 'delete-item') {
      appState.items = appState.items.filter((i) => i.id !== itemId);
      appState.isDemoData = false;
      renderAll();
      scheduleSave(true);
    }
  });

  rulesBody.addEventListener('change', (e) => {
    if (e.target.dataset.action !== 'toggle-active') return;
    const row = e.target.closest('tr[data-item-id]');
    const item = appState.items.find((i) => i.id === row?.dataset.itemId);
    if (!item) return;
    item.active = e.target.checked;
    appState.isDemoData = false;
    renderAll();
    scheduleSave(true);
  });

  // Modal controls
  document.getElementById('addItemBtn').addEventListener('click', () => openItemModal(null));
  document.getElementById('addRuleFromTabBtn').addEventListener('click', () => openItemModal(null));
  document.getElementById('closeModalBtn').addEventListener('click', () => document.getElementById('itemModal').close());
  document.getElementById('cancelModalBtn').addEventListener('click', () => document.getElementById('itemModal').close());
  function promoteModalToDefaultScopeIfNeeded() {
    const existingId = document.getElementById('itemIdField').value.trim();
    if (!existingId || ui.modalEditScope !== 'month') return;
    ui.modalEditScope = 'default';
    document.getElementById('scopeMonthBtn').classList.remove('active');
    document.getElementById('scopeDefaultBtn').classList.add('active');
    document.getElementById('itemActiveWrap').classList.remove('hidden');
    document.getElementById('itemSkipMonthWrap').classList.add('hidden');
  }

  document.getElementById('itemFrequencyField').addEventListener('change', () => {
    promoteModalToDefaultScopeIfNeeded();
    updateFrequencyFieldsVisibility();
  });

  document.getElementById('itemTypeField').addEventListener('change', (e) => {
    promoteModalToDefaultScopeIfNeeded();
    const catSelect = document.getElementById('itemCategoryField');
    if (e.target.value === 'income') {
      catSelect.value = 'income';
    } else if (catSelect.value === 'income') {
      catSelect.value = 'credit_card';
    }
  });

  document.getElementById('itemCategoryField').addEventListener('change', promoteModalToDefaultScopeIfNeeded);
  document.getElementById('itemNameField').addEventListener('input', promoteModalToDefaultScopeIfNeeded);

  document.querySelectorAll('[data-template]').forEach((btn) => {
    btn.addEventListener('click', () => applyTemplate(btn.dataset.template));
  });

  document.querySelectorAll('[data-edit-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = document.getElementById('itemIdField').value.trim();
      const monthKey = document.getElementById('itemEditMonthField').value.trim();
      const item = appState.items.find((i) => i.id === id);
      if (!item || !monthKey) return;
      ui.modalEditScope = btn.dataset.editScope;
      populateModalFieldsForScope(item, ui.modalEditScope, monthKey);
    });
  });

  document.getElementById('deleteItemModalBtn').addEventListener('click', () => {
    const id = document.getElementById('itemIdField').value;
    if (!id) return;
    appState.items = appState.items.filter((i) => i.id !== id);
    appState.isDemoData = false;
    document.getElementById('itemModal').close();
    renderAll();
    scheduleSave(true);
  });

  document.getElementById('itemForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const existingId = document.getElementById('itemIdField').value.trim();
    const editMonthKey = document.getElementById('itemEditMonthField').value.trim();
    const frequency = document.getElementById('itemFrequencyField').value;

    if (existingId && ui.modalEditScope === 'month' && editMonthKey) {
      const item = appState.items.find((i) => i.id === existingId);
      if (item) {
        if (!item.monthlyOverrides) item.monthlyOverrides = {};
        const usesDayOfMonth = item.frequency === 'monthly' || item.frequency === 'quarterly' || item.frequency === 'annual';
        item.monthlyOverrides[editMonthKey] = {
          amount: roundCurrency(Number(document.getElementById('itemAmountField').value) || 0),
          ...(usesDayOfMonth
            ? { dueDay: Math.max(1, Math.min(31, Number(document.getElementById('itemDueDayField').value) || 1)) }
            : {}),
          notes: document.getElementById('itemNotesField').value.trim(),
          autopay: document.getElementById('itemAutopayField').checked,
          skipped: document.getElementById('itemSkipMonthField').checked,
        };
      }
    } else {
      const payload = {
        id: existingId || `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: document.getElementById('itemTypeField').value,
        category: document.getElementById('itemCategoryField').value,
        name: document.getElementById('itemNameField').value.trim(),
        amount: roundCurrency(Number(document.getElementById('itemAmountField').value) || 0),
        frequency,
        dueDay: Math.max(1, Math.min(31, Number(document.getElementById('itemDueDayField').value) || 1)),
        anchorDate: frequency === 'monthly' ? undefined : document.getElementById('itemAnchorDateField').value || getTodayDateKey(),
        notes: document.getElementById('itemNotesField').value.trim(),
        autopay: document.getElementById('itemAutopayField').checked,
        active: document.getElementById('itemActiveField').checked,
      };

      if (existingId) {
        const idx = appState.items.findIndex((i) => i.id === existingId);
        if (idx >= 0) {
          payload.paidOccurrences = appState.items[idx].paidOccurrences || [];
          payload.monthlyOverrides = appState.items[idx].monthlyOverrides || {};
          appState.items[idx] = payload;
        }
      } else {
        payload.paidOccurrences = [];
        payload.monthlyOverrides = {};
        appState.items.push(payload);
      }
    }

    appState.isDemoData = false;
    document.getElementById('itemModal').close();
    renderAll();
    scheduleSave(true);
  });

  // Export & Import JSON
  document.getElementById('exportBtn').addEventListener('click', () => {
    if (vaultStatus.encrypted) {
      const downloadEncrypted = confirm(
        'Your vault is encrypted. Click OK to export an ENCRYPTED backup, or Cancel to export decrypted JSON.'
      );
      if (downloadEncrypted) {
        window.location.href = '/api/vault/export-encrypted';
        return;
      }
    }
    const blob = new Blob([JSON.stringify(appState, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `checking-balance-backup-${getTodayDateKey()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('importInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed && parsed.encrypted === true && typeof parsed.ciphertext === 'string') {
        const pw = prompt('This backup file is encrypted. Enter its master password:');
        if (!pw) return;
        const res = await fetch('/api/vault/import-encrypted', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ envelope: parsed, password: pw }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not decrypt backup');
        appState = data.state;
        renderAll();
        setSaveStatus('Imported');
        return;
      }
      const res = await fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      if (!res.ok) throw new Error('Invalid backup format');
      appState = await res.json();
      renderAll();
      setSaveStatus(vaultStatus.encrypted ? 'Encrypted & Imported' : 'Imported');
    } catch (err) {
      alert(`Could not import JSON backup: ${err.message}`);
    } finally {
      e.target.value = '';
    }
  });

  // Vault Unlock & Security Controls
  document.getElementById('unlockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = document.getElementById('unlockPasswordInput').value;
    const errEl = document.getElementById('unlockError');
    const btn = document.getElementById('unlockSubmitBtn');
    errEl.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Decrypting...';
    try {
      const res = await fetch('/api/vault/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (!res.ok) {
        errEl.textContent = data.error || 'Failed to unlock vault';
        errEl.classList.remove('hidden');
        return;
      }
      vaultStatus = { encrypted: Boolean(data.encrypted), unlocked: true, cooldownMs: 0 };
      appState = data.state;
      document.getElementById('unlockPasswordInput').value = '';
      showDashboardShell();
      renderAll();
      setSaveStatus(vaultStatus.encrypted ? 'Encrypted & Saved' : 'Saved');
    } catch (err) {
      errEl.textContent = err.message || 'Connection error';
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Decrypt & Unlock';
    }
  });

  document.getElementById('vaultSecurityBtn').addEventListener('click', openSecurityModal);
  document.getElementById('closeSecurityModalBtn').addEventListener('click', () => document.getElementById('securityModal').close());
  document.getElementById('cancelSecurityModalBtn').addEventListener('click', () => document.getElementById('securityModal').close());

  document.getElementById('lockVaultBtn').addEventListener('click', async () => {
    await fetch('/api/vault/lock', { method: 'POST' });
    vaultStatus = { encrypted: true, unlocked: false, cooldownMs: 0 };
    showUnlockScreen();
  });

  document.getElementById('exportEncryptedBtn').addEventListener('click', () => {
    window.location.href = '/api/vault/export-encrypted';
  });

  document.getElementById('enableEncryptionForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const currentPassword = document.getElementById('secCurrentPasswordInput').value;
    const password = document.getElementById('secNewPasswordInput').value;
    const confirmPassword = document.getElementById('secConfirmPasswordInput').value;
    const errEl = document.getElementById('securityFormError');
    errEl.classList.add('hidden');

    if (password !== confirmPassword) {
      errEl.textContent = 'New password and confirmation do not match.';
      errEl.classList.remove('hidden');
      return;
    }

    const res = await fetch('/api/vault/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      errEl.textContent = data.error || 'Could not enable encryption.';
      errEl.classList.remove('hidden');
      return;
    }

    vaultStatus = { encrypted: true, unlocked: true, cooldownMs: 0 };
    appState = data.state;
    document.getElementById('securityModal').close();
    updateVaultButtons();
    renderAll();
    setSaveStatus('Encrypted & Saved');
  });

  document.getElementById('disableEncryptionForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = document.getElementById('secDisablePasswordInput').value;
    const errEl = document.getElementById('securityFormError');
    errEl.classList.add('hidden');

    const res = await fetch('/api/vault/disable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json();
    if (!res.ok) {
      errEl.textContent = data.error || 'Incorrect master password.';
      errEl.classList.remove('hidden');
      return;
    }

    vaultStatus = { encrypted: false, unlocked: true, cooldownMs: 0 };
    appState = data.state;
    document.getElementById('securityModal').close();
    updateVaultButtons();
    renderAll();
    setSaveStatus('Saved (Unencrypted)');
  });

  // Monthly Budgets (Planning Only) controls
  document.getElementById('budgetMonthInput').addEventListener('change', (e) => {
    if (!e.target.value) return;
    ui.budgetMonthKey = e.target.value;
    renderBudgets();
  });

  document.getElementById('budgetPrevMonthBtn').addEventListener('click', () => {
    ui.budgetMonthKey = shiftMonthKey(ui.budgetMonthKey, -1);
    renderBudgets();
  });

  document.getElementById('budgetNextMonthBtn').addEventListener('click', () => {
    ui.budgetMonthKey = shiftMonthKey(ui.budgetMonthKey, 1);
    renderBudgets();
  });

  document.getElementById('budgetIncomeTargetInput').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    if (!Number.isFinite(val) || val < 0) return;
    const plan = ensureBudgetPlan();
    plan.monthlyIncomeTargets[ui.budgetMonthKey] = roundCurrency(val);
    if (ui.budgetMonthKey === toMonthKey(getTodayDateKey())) {
      plan.monthlyIncomeTarget = roundCurrency(val);
    }
    renderBudgets({ skipBudgetTable: true });
    scheduleSave();
  });

  document.getElementById('budgetCategoryFilter').addEventListener('change', (e) => {
    ui.budgetCategoryFilter = e.target.value;
    renderBudgets();
  });

  document.getElementById('budgetSearchInput').addEventListener('input', (e) => {
    ui.budgetSearchQuery = e.target.value;
    renderBudgets();
  });

  document.getElementById('loadPredefinedBudgetsBtn').addEventListener('click', () => {
    const plan = ensureBudgetPlan();
    const existingIds = new Set(plan.items.map((i) => i.id));
    let added = 0;
    for (const tpl of PREDEFINED_BUDGET_TEMPLATES) {
      if (existingIds.has(tpl.id)) continue;
      plan.items.push({
        id: tpl.id,
        name: tpl.name,
        category: tpl.category,
        plannedAmount: tpl.plannedAmount,
        active: true,
        notes: tpl.notes,
        monthlyData: {},
      });
      added += 1;
    }
    if (plan.monthlyIncomeTarget === 0) {
      plan.monthlyIncomeTarget = 6400;
    }
    renderBudgets();
    if (added > 0) {
      scheduleSave(true);
    } else {
      setSaveStatus('All predefined budgets already loaded');
    }
  });

  document.getElementById('copyPrevBudgetBtn').addEventListener('click', () => {
    const plan = ensureBudgetPlan();
    const targetMonth = ui.budgetMonthKey;
    const prevMonth = shiftMonthKey(targetMonth, -1);
    let copied = 0;

    if (plan.monthlyIncomeTargets?.[prevMonth] != null) {
      plan.monthlyIncomeTargets[targetMonth] = plan.monthlyIncomeTargets[prevMonth];
      copied += 1;
    }

    for (const item of plan.items) {
      const prevData = item.monthlyData?.[prevMonth];
      if (!prevData || prevData.plannedAmount == null) continue;
      if (!item.monthlyData) item.monthlyData = {};
      item.monthlyData[targetMonth] = {
        ...(item.monthlyData[targetMonth] || {}),
        plannedAmount: prevData.plannedAmount,
        ...(typeof prevData.notes === 'string' ? { notes: prevData.notes } : {}),
      };
      copied += 1;
    }

    renderBudgets();
    if (copied > 0) {
      scheduleSave(true);
    } else {
      setSaveStatus(`No custom planned budgets in ${formatMonthLabel(prevMonth, true)}`);
    }
  });

  document.getElementById('resetBudgetActualsBtn').addEventListener('click', () => {
    const plan = ensureBudgetPlan();
    const monthKey = ui.budgetMonthKey;
    for (const item of plan.items) {
      if (item.monthlyData?.[monthKey]) {
        delete item.monthlyData[monthKey].actualAmount;
        if (Object.keys(item.monthlyData[monthKey]).length === 0) {
          delete item.monthlyData[monthKey];
        }
      }
    }
    renderBudgets();
    scheduleSave(true);
  });

  const budgetBody = document.getElementById('budgetTableBody');
  budgetBody.addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-budget-id]');
    if (!row) return;
    const budgetId = row.dataset.budgetId;
    const actionBtn = e.target.closest('[data-budget-action]');
    if (!actionBtn) return;

    const plan = ensureBudgetPlan();
    const item = plan.items.find((i) => i.id === budgetId);
    if (!item) return;
    const action = actionBtn.dataset.budgetAction;

    if (action === 'edit-budget') {
      openBudgetModal(item);
    } else if (action === 'delete-budget') {
      plan.items = plan.items.filter((i) => i.id !== budgetId);
      renderBudgets();
      scheduleSave(true);
    } else if (action === 'reset-month-planned') {
      if (item.monthlyData?.[ui.budgetMonthKey]) {
        delete item.monthlyData[ui.budgetMonthKey].plannedAmount;
        if (Object.keys(item.monthlyData[ui.budgetMonthKey]).length === 0) {
          delete item.monthlyData[ui.budgetMonthKey];
        }
      }
      renderBudgets();
      scheduleSave(true);
    }
  });

  budgetBody.addEventListener('change', (e) => {
    const action = e.target.dataset.budgetAction;
    if (!action) return;
    const row = e.target.closest('tr[data-budget-id]');
    const item = ensureBudgetPlan().items.find((i) => i.id === row?.dataset.budgetId);
    if (!item) return;

    if (action === 'toggle-active') {
      item.active = e.target.checked;
      renderBudgets();
      scheduleSave(true);
    } else if (action === 'inline-planned' || action === 'inline-actual') {
      renderBudgets();
    }
  });

  budgetBody.addEventListener('input', (e) => {
    const action = e.target.dataset.budgetAction;
    if (action !== 'inline-planned' && action !== 'inline-actual') return;
    const row = e.target.closest('tr[data-budget-id]');
    const item = ensureBudgetPlan().items.find((i) => i.id === row?.dataset.budgetId);
    const nextVal = Number(e.target.value);
    if (!item || !Number.isFinite(nextVal) || nextVal < 0) return;

    if (!item.monthlyData) item.monthlyData = {};
    const monthKey = ui.budgetMonthKey;
    const current = item.monthlyData[monthKey] || {};
    if (action === 'inline-planned') {
      item.monthlyData[monthKey] = { ...current, plannedAmount: roundCurrency(nextVal) };
    } else {
      item.monthlyData[monthKey] = { ...current, actualAmount: roundCurrency(nextVal) };
    }
    renderBudgets({ skipBudgetTable: true });
    scheduleSave();
  });

  // Budget Modal
  document.getElementById('addBudgetItemBtn').addEventListener('click', () => openBudgetModal(null));
  document.getElementById('closeBudgetModalBtn').addEventListener('click', () => document.getElementById('budgetModal').close());
  document.getElementById('cancelBudgetModalBtn').addEventListener('click', () => document.getElementById('budgetModal').close());

  document.querySelectorAll('[data-budget-template]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.budgetTemplate;
      const tpl = PREDEFINED_BUDGET_TEMPLATES.find((t) => t.category === cat);
      if (!tpl) return;
      document.getElementById('budgetNameField').value = tpl.name;
      document.getElementById('budgetCategoryField').value = tpl.category;
      document.getElementById('budgetPlannedField').value = tpl.plannedAmount;
      document.getElementById('budgetNotesField').value = tpl.notes;
    });
  });

  document.getElementById('deleteBudgetModalBtn').addEventListener('click', () => {
    const id = document.getElementById('budgetItemIdField').value;
    if (!id) return;
    const plan = ensureBudgetPlan();
    plan.items = plan.items.filter((i) => i.id !== id);
    document.getElementById('budgetModal').close();
    renderBudgets();
    scheduleSave(true);
  });

  document.getElementById('budgetForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const plan = ensureBudgetPlan();
    const existingId = document.getElementById('budgetItemIdField').value.trim();
    const payload = {
      id: existingId || `bud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: document.getElementById('budgetNameField').value.trim(),
      category: document.getElementById('budgetCategoryField').value,
      plannedAmount: roundCurrency(Number(document.getElementById('budgetPlannedField').value) || 0),
      notes: document.getElementById('budgetNotesField').value.trim(),
      active: document.getElementById('budgetActiveField').checked,
    };

    if (existingId) {
      const idx = plan.items.findIndex((i) => i.id === existingId);
      if (idx >= 0) {
        payload.monthlyData = plan.items[idx].monthlyData || {};
        plan.items[idx] = payload;
      }
    } else {
      payload.monthlyData = {};
      plan.items.push(payload);
    }

    document.getElementById('budgetModal').close();
    renderBudgets();
    scheduleSave(true);
  });

  // Theme toggle
  document.getElementById('themeToggleBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('bank_dashboard_theme', next);
  });
}

async function boot() {
  initTheme();
  populateCategorySelects();
  wireEvents();
  vaultStatus = await fetchVaultStatus();
  if (vaultStatus.encrypted && !vaultStatus.unlocked) {
    showUnlockScreen();
    return;
  }
  showDashboardShell();
  appState = await fetchState();
  if (appState) {
    renderAll();
    setSaveStatus(vaultStatus.encrypted ? 'Encrypted & Saved' : 'Saved');
  }
}

boot().catch((err) => {
  console.error(err);
  setSaveStatus('Connection error', true);
});
