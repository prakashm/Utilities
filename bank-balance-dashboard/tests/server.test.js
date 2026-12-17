import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.js';

async function startTestServer() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bank-dash-test-'));
  const dataFilePath = path.join(tempDir, 'ledger.json');
  const server = createAppServer({ dataFilePath, scryptOptions: { N: 1024 } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    dataFilePath,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await fs.rm(tempDir, { recursive: true, force: true });
    },
  };
}

test('server serves starter state, persists updates, resets, and serves static assets', async () => {
  const ctx = await startTestServer();
  try {
    const healthRes = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true });

    // Initial GET creates starter state on disk
    const stateRes = await fetch(`${ctx.baseUrl}/api/state`);
    assert.equal(stateRes.status, 200);
    const starter = await stateRes.json();
    assert.equal(starter.isDemoData, true);
    assert.ok(starter.items.some((i) => i.dueDay === 11 && i.amount === 1000));
    assert.ok(starter.items.some((i) => i.dueDay === 15 && i.amount === 2000));

    // PUT updates checkingBalance, monthlySnapshots, and monthlyOverrides and persists
    starter.checkingBalance = 7250;
    starter.isDemoData = false;
    starter.monthlySnapshots = {
      '2027-01': { checkingBalance: 8100, safetyBuffer: 1200 },
    };
    const cc11 = starter.items.find((i) => i.id === 'cc-11th');
    cc11.monthlyOverrides = {
      '2027-01': { amount: 1450, dueDay: 12, notes: 'Jan statement' },
    };
    assert.ok(starter.monthlyBudgetPlan.items.some((b) => b.category === 'grocery'));
    starter.monthlyBudgetPlan.items[0].monthlyData = {
      '2026-12': { plannedAmount: 2200, actualAmount: 2150 },
    };
    const putRes = await fetch(`${ctx.baseUrl}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(starter),
    });
    assert.equal(putRes.status, 200);
    const saved = await putRes.json();
    assert.equal(saved.checkingBalance, 7250);
    assert.equal(saved.monthlySnapshots['2027-01'].checkingBalance, 8100);
    assert.equal(saved.items.find((i) => i.id === 'cc-11th').monthlyOverrides['2027-01'].amount, 1450);
    assert.equal(saved.monthlyBudgetPlan.items[0].monthlyData['2026-12'].actualAmount, 2150);

    const diskRaw = JSON.parse(await fs.readFile(ctx.dataFilePath, 'utf8'));
    assert.equal(diskRaw.checkingBalance, 7250);
    assert.equal(diskRaw.monthlySnapshots['2027-01'].safetyBuffer, 1200);
    assert.equal(diskRaw.monthlyBudgetPlan.items[0].monthlyData['2026-12'].plannedAmount, 2200);

    // POST reset blank
    const blankRes = await fetch(`${ctx.baseUrl}/api/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'blank' }),
    });
    assert.equal(blankRes.status, 200);
    const blank = await blankRes.json();
    assert.equal(blank.items.length, 0);
    assert.equal(blank.monthlyBudgetPlan.items.length, 0);
    assert.equal(blank.checkingBalance, 0);

    // Static assets
    const htmlRes = await fetch(`${ctx.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Checking Balance Planner/);

    const sharedRes = await fetch(`${ctx.baseUrl}/shared/cashflow.js`);
    assert.equal(sharedRes.status, 200);

    const budgetsSharedRes = await fetch(`${ctx.baseUrl}/shared/budgets.js`);
    assert.equal(budgetsSharedRes.status, 200);
  } finally {
    await ctx.close();
  }
});

test('vault encryption protects stored ledger, rotates one-time keys on save, and gates locked reads', async () => {
  const ctx = await startTestServer();
  try {
    // Load initial unencrypted state
    const initialRes = await fetch(`${ctx.baseUrl}/api/state`);
    assert.equal(initialRes.status, 200);
    const initialState = await initialRes.json();

    // Enable encryption with master password
    const enableRes = await fetch(`${ctx.baseUrl}/api/vault/enable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'MasterVaultPassword!42' }),
    });
    assert.equal(enableRes.status, 200);
    const enabled = await enableRes.json();
    assert.equal(enabled.encrypted, true);
    assert.equal(enabled.unlocked, true);

    // Disk file must be encrypted (no plaintext PII)
    const diskText1 = await fs.readFile(ctx.dataFilePath, 'utf8');
    assert.equal(diskText1.includes('Credit Card'), false);
    assert.equal(diskText1.includes('Home Mortgage'), false);
    const env1 = JSON.parse(diskText1);
    assert.equal(env1.encrypted, true);

    // Save an update while unlocked -> produces a new one-time salt, DEK, IV, ciphertext
    initialState.checkingBalance = 9876;
    const putRes = await fetch(`${ctx.baseUrl}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(initialState),
    });
    assert.equal(putRes.status, 200);
    const env2 = JSON.parse(await fs.readFile(ctx.dataFilePath, 'utf8'));
    assert.notEqual(env2.kdf.salt, env1.kdf.salt);
    assert.notEqual(env2.wrappedDek, env1.wrappedDek);
    assert.notEqual(env2.ciphertext, env1.ciphertext);

    // Lock vault -> state endpoints must return 423 Locked
    const lockRes = await fetch(`${ctx.baseUrl}/api/vault/lock`, { method: 'POST' });
    assert.equal(lockRes.status, 200);
    assert.deepEqual(await lockRes.json(), { encrypted: true, unlocked: false });

    const lockedGet = await fetch(`${ctx.baseUrl}/api/state`);
    assert.equal(lockedGet.status, 423);

    const lockedPut = await fetch(`${ctx.baseUrl}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(initialState),
    });
    assert.equal(lockedPut.status, 423);

    // Wrong password -> 401
    const badUnlock = await fetch(`${ctx.baseUrl}/api/vault/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'WrongPassword!' }),
    });
    assert.equal(badUnlock.status, 401);

    // Correct password -> 200 and returns updated balance 9876
    const goodUnlock = await fetch(`${ctx.baseUrl}/api/vault/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'MasterVaultPassword!42' }),
    });
    assert.equal(goodUnlock.status, 200);
    const unlocked = await goodUnlock.json();
    assert.equal(unlocked.unlocked, true);
    assert.equal(unlocked.state.checkingBalance, 9876);

    // Disable encryption -> restores plaintext on disk
    const disableRes = await fetch(`${ctx.baseUrl}/api/vault/disable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'MasterVaultPassword!42' }),
    });
    assert.equal(disableRes.status, 200);
    const plainDisk = JSON.parse(await fs.readFile(ctx.dataFilePath, 'utf8'));
    assert.equal(plainDisk.encrypted, undefined);
    assert.equal(plainDisk.checkingBalance, 9876);
  } finally {
    await ctx.close();
  }
});

test('first run moves ledger.json.demo to ledger.json when ledger.json is absent', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bank-dash-demo-move-'));
  const dataFilePath = path.join(tempDir, 'ledger.json');
  const demoPath = `${dataFilePath}.demo`;
  await fs.writeFile(
    demoPath,
    JSON.stringify({ accountName: 'Demo Checking', checkingBalance: 4321, safetyBuffer: 500, items: [] }),
    'utf8'
  );

  const server = createAppServer({ dataFilePath, scryptOptions: { N: 1024 } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${baseUrl}/api/state`);
    assert.equal(res.status, 200);
    const state = await res.json();
    assert.equal(state.accountName, 'Demo Checking');
    assert.equal(state.checkingBalance, 4321);

    // ledger.json exists and ledger.json.demo was moved
    const movedExists = await fs.stat(dataFilePath).then(() => true, () => false);
    const demoStillExists = await fs.stat(demoPath).then(() => true, () => false);
    assert.equal(movedExists, true);
    assert.equal(demoStillExists, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
