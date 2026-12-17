import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStarterState, CATEGORY_META, FREQUENCY_META } from './shared/cashflow.js';
import { BUDGET_CATEGORY_META, createDefaultBudgetPlan } from './shared/budgets.js';
import {
  InvalidPasswordError,
  decryptLedger,
  encryptLedger,
  isEncryptedEnvelope,
  validateMasterPassword,
} from './cryptoVault.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const SHARED_DIR = path.join(ROOT_DIR, 'src', 'shared');
const DEFAULT_DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(ROOT_DIR, 'data', 'ledger.json');
const DEFAULT_DEMO_SEED_FILE = process.env.DEMO_LEDGER_FILE
  ? path.resolve(process.env.DEMO_LEDGER_FILE)
  : null;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sanitizeMonthlyOverrides(rawOverrides) {
  if (!rawOverrides || typeof rawOverrides !== 'object') return {};
  const result = {};
  for (const [monthKey, val] of Object.entries(rawOverrides)) {
    if (!/^\d{4}-\d{2}$/.test(monthKey) || !val || typeof val !== 'object') continue;
    const entry = {};
    if (val.amount != null && Number.isFinite(Number(val.amount))) {
      entry.amount = Math.max(0, Math.round((Number(val.amount) + Number.EPSILON) * 100) / 100);
    }
    if (val.dueDay != null && Number.isFinite(Number(val.dueDay))) {
      entry.dueDay = Math.max(1, Math.min(31, Math.round(Number(val.dueDay))));
    }
    if (typeof val.notes === 'string') {
      entry.notes = val.notes.slice(0, 400);
    }
    if (typeof val.autopay === 'boolean') {
      entry.autopay = val.autopay;
    }
    if (typeof val.skipped === 'boolean') {
      entry.skipped = val.skipped;
    }
    if (Object.keys(entry).length > 0) {
      result[monthKey] = entry;
    }
  }
  return result;
}

function sanitizeMonthlySnapshots(rawSnapshots) {
  if (!rawSnapshots || typeof rawSnapshots !== 'object') return {};
  const result = {};
  for (const [monthKey, val] of Object.entries(rawSnapshots)) {
    if (!/^\d{4}-\d{2}$/.test(monthKey) || !val || typeof val !== 'object') continue;
    const checkingBalance = Number(val.checkingBalance);
    const safetyBuffer = Number(val.safetyBuffer);
    result[monthKey] = {
      checkingBalance: Number.isFinite(checkingBalance) ? Math.round((checkingBalance + Number.EPSILON) * 100) / 100 : 0,
      safetyBuffer: Number.isFinite(safetyBuffer) ? Math.max(0, Math.round((safetyBuffer + Number.EPSILON) * 100) / 100) : 0,
      updatedAt: typeof val.updatedAt === 'string' ? val.updatedAt : new Date().toISOString(),
    };
  }
  return result;
}

function sanitizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim() || `item-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const name = String(raw.name || 'Untitled Item').trim().slice(0, 120);
  const type = raw.type === 'income' ? 'income' : 'expense';
  const defaultCat = type === 'income' ? 'income' : 'other';
  const category = CATEGORY_META[raw.category] ? raw.category : defaultCat;
  const frequency = FREQUENCY_META[raw.frequency] ? raw.frequency : 'monthly';
  const amount = Math.max(0, Number(raw.amount) || 0);
  const dueDay = Math.max(1, Math.min(31, Math.round(Number(raw.dueDay) || 1)));
  const dueMonth = raw.dueMonth ? Math.max(1, Math.min(12, Math.round(Number(raw.dueMonth)))) : undefined;
  const anchorDate = typeof raw.anchorDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.anchorDate) ? raw.anchorDate : undefined;
  const paidOccurrences = Array.isArray(raw.paidOccurrences)
    ? Array.from(new Set(raw.paidOccurrences.filter((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))))
    : [];
  const monthlyOverrides = sanitizeMonthlyOverrides(raw.monthlyOverrides);

  return {
    id,
    name,
    type,
    category,
    amount: Math.round((amount + Number.EPSILON) * 100) / 100,
    frequency,
    dueDay,
    ...(dueMonth ? { dueMonth } : {}),
    ...(anchorDate ? { anchorDate } : {}),
    autopay: Boolean(raw.autopay),
    active: raw.active !== false,
    notes: String(raw.notes || '').slice(0, 400),
    paidOccurrences,
    ...(Object.keys(monthlyOverrides).length > 0 ? { monthlyOverrides } : {}),
  };
}

function sanitizeBudgetMonthlyData(rawData) {
  if (!rawData || typeof rawData !== 'object') return {};
  const result = {};
  for (const [monthKey, val] of Object.entries(rawData)) {
    if (!/^\d{4}-\d{2}$/.test(monthKey) || !val || typeof val !== 'object') continue;
    const entry = {};
    if (val.plannedAmount != null && Number.isFinite(Number(val.plannedAmount))) {
      entry.plannedAmount = Math.max(0, Math.round((Number(val.plannedAmount) + Number.EPSILON) * 100) / 100);
    }
    if (val.actualAmount != null && Number.isFinite(Number(val.actualAmount))) {
      entry.actualAmount = Math.max(0, Math.round((Number(val.actualAmount) + Number.EPSILON) * 100) / 100);
    }
    if (typeof val.notes === 'string') {
      entry.notes = val.notes.slice(0, 400);
    }
    if (Object.keys(entry).length > 0) {
      result[monthKey] = entry;
    }
  }
  return result;
}

function sanitizeBudgetPlan(rawPlan) {
  if (rawPlan === undefined) {
    return createDefaultBudgetPlan();
  }
  const plan = rawPlan && typeof rawPlan === 'object' ? rawPlan : {};
  const monthlyIncomeTarget = Math.max(
    0,
    Math.round(((Number(plan.monthlyIncomeTarget) || 0) + Number.EPSILON) * 100) / 100
  );

  const monthlyIncomeTargets = {};
  if (plan.monthlyIncomeTargets && typeof plan.monthlyIncomeTargets === 'object') {
    for (const [monthKey, val] of Object.entries(plan.monthlyIncomeTargets)) {
      if (!/^\d{4}-\d{2}$/.test(monthKey) || !Number.isFinite(Number(val))) continue;
      monthlyIncomeTargets[monthKey] = Math.max(0, Math.round((Number(val) + Number.EPSILON) * 100) / 100);
    }
  }

  const items = Array.isArray(plan.items)
    ? plan.items
        .map((raw) => {
          if (!raw || typeof raw !== 'object') return null;
          const id =
            String(raw.id || '').trim() || `bud-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const name = String(raw.name || 'Untitled Budget').trim().slice(0, 120);
          const category = BUDGET_CATEGORY_META[raw.category] ? raw.category : 'other';
          const plannedAmount = Math.max(
            0,
            Math.round(((Number(raw.plannedAmount) || 0) + Number.EPSILON) * 100) / 100
          );
          const monthlyData = sanitizeBudgetMonthlyData(raw.monthlyData);
          return {
            id,
            name,
            category,
            plannedAmount,
            active: raw.active !== false,
            notes: String(raw.notes || '').slice(0, 400),
            ...(Object.keys(monthlyData).length > 0 ? { monthlyData } : {}),
          };
        })
        .filter(Boolean)
    : [];

  return {
    monthlyIncomeTarget,
    monthlyIncomeTargets,
    items,
  };
}

export function sanitizeState(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const items = Array.isArray(input.items) ? input.items.map(sanitizeItem).filter(Boolean) : [];
  return {
    accountName: String(input.accountName || 'Primary Checking').trim().slice(0, 80) || 'Primary Checking',
    checkingBalance: Math.round(((Number(input.checkingBalance) || 0) + Number.EPSILON) * 100) / 100,
    safetyBuffer: Math.max(0, Math.round(((Number(input.safetyBuffer) || 0) + Number.EPSILON) * 100) / 100),
    isDemoData: Boolean(input.isDemoData),
    updatedAt: new Date().toISOString(),
    monthlySnapshots: sanitizeMonthlySnapshots(input.monthlySnapshots),
    monthlyBudgetPlan: sanitizeBudgetPlan(input.monthlyBudgetPlan),
    items,
  };
}

async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > 2 * 1024 * 1024) {
      throw new Error('Request body too large');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readRawDataFile(dataFilePath, demoSeedFile = DEFAULT_DEMO_SEED_FILE) {
  await fs.mkdir(path.dirname(dataFilePath), { recursive: true });
  try {
    const raw = await fs.readFile(dataFilePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;

    // First-run initialization: move <dataFile>.demo (e.g. ledger.json.demo) into ledger.json if present
    const localDemoPath = `${dataFilePath}.demo`;
    try {
      await fs.access(localDemoPath);
      await fs.rename(localDemoPath, dataFilePath);
      const movedRaw = await fs.readFile(dataFilePath, 'utf8');
      return JSON.parse(movedRaw);
    } catch (demoErr) {
      if (demoErr.code !== 'ENOENT') throw demoErr;
    }

    // Fallback seed file (e.g. baked into Docker image when volume is empty)
    if (demoSeedFile) {
      try {
        await fs.copyFile(demoSeedFile, dataFilePath);
        const copiedRaw = await fs.readFile(dataFilePath, 'utf8');
        return JSON.parse(copiedRaw);
      } catch (seedErr) {
        if (seedErr.code !== 'ENOENT') throw seedErr;
      }
    }

    const starter = createStarterState();
    await fs.writeFile(dataFilePath, JSON.stringify(starter, null, 2), 'utf8');
    return starter;
  }
}

async function writeRawFile(dataFilePath, payload) {
  await fs.mkdir(path.dirname(dataFilePath), { recursive: true });
  const tempPath = `${dataFilePath}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), 'utf8');
  await fs.rename(tempPath, dataFilePath);
}

function safeResolve(baseDir, requestPath) {
  const normalized = path.posix.normalize(requestPath).replace(/^(\.\.[/\\])+/, '');
  const resolved = path.resolve(baseDir, normalized.replace(/^\/+/, ''));
  if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
    return null;
  }
  return resolved;
}

export function createAppServer({ dataFilePath = DEFAULT_DATA_FILE, demoSeedFile = DEFAULT_DEMO_SEED_FILE, scryptOptions = {} } = {}) {
  let sessionSecretBuf = null;
  let failedUnlockAttempts = 0;
  let lockedUntilMs = 0;

  function clearSessionSecret() {
    if (sessionSecretBuf) {
      sessionSecretBuf.fill(0);
      sessionSecretBuf = null;
    }
  }

  function setSessionSecret(password) {
    clearSessionSecret();
    sessionSecretBuf = Buffer.from(password, 'utf8');
  }

  async function persistLedgerState(nextState) {
    if (sessionSecretBuf) {
      const envelope = encryptLedger(nextState, sessionSecretBuf, scryptOptions);
      await writeRawFile(dataFilePath, envelope);
    } else {
      await writeRawFile(dataFilePath, nextState);
    }
  }

  async function getVaultStatus() {
    const rawDoc = await readRawDataFile(dataFilePath, demoSeedFile);
    const encrypted = isEncryptedEnvelope(rawDoc);
    const cooldownMs = Math.max(0, lockedUntilMs - Date.now());
    return {
      encrypted,
      unlocked: !encrypted || Boolean(sessionSecretBuf),
      cooldownMs,
      rawDoc,
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(reqUrl.pathname);

      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/vault/status' && req.method === 'GET') {
        const status = await getVaultStatus();
        return sendJson(res, 200, {
          encrypted: status.encrypted,
          unlocked: status.unlocked,
          cooldownMs: status.cooldownMs,
        });
      }

      if (pathname === '/api/vault/unlock' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const password = typeof body?.password === 'string' ? body.password : '';
        const now = Date.now();
        if (lockedUntilMs > now) {
          return sendJson(res, 429, {
            error: `Too many failed attempts. Wait ${Math.ceil((lockedUntilMs - now) / 1000)}s and try again.`,
            cooldownMs: lockedUntilMs - now,
          });
        }

        const rawDoc = await readRawDataFile(dataFilePath, demoSeedFile);
        if (!isEncryptedEnvelope(rawDoc)) {
          return sendJson(res, 200, { unlocked: true, encrypted: false, state: sanitizeState(rawDoc) });
        }

        try {
          const decrypted = decryptLedger(rawDoc, password);
          const cleanState = sanitizeState(decrypted);
          failedUnlockAttempts = 0;
          lockedUntilMs = 0;
          setSessionSecret(password);
          return sendJson(res, 200, { unlocked: true, encrypted: true, state: cleanState });
        } catch (err) {
          if (err instanceof InvalidPasswordError) {
            failedUnlockAttempts += 1;
            if (failedUnlockAttempts >= 3) {
              const penaltySec = Math.min(30, 2 ** (failedUnlockAttempts - 2));
              lockedUntilMs = Date.now() + penaltySec * 1000;
            }
            return sendJson(res, 401, {
              error: 'Incorrect master password.',
              cooldownMs: Math.max(0, lockedUntilMs - Date.now()),
            });
          }
          throw err;
        }
      }

      if (pathname === '/api/vault/lock' && req.method === 'POST') {
        clearSessionSecret();
        const rawDoc = await readRawDataFile(dataFilePath, demoSeedFile);
        const encrypted = isEncryptedEnvelope(rawDoc);
        return sendJson(res, 200, { encrypted, unlocked: !encrypted });
      }

      if (pathname === '/api/vault/enable' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const newPassword = typeof body?.password === 'string' ? body.password : '';
        const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
        const check = validateMasterPassword(newPassword);
        if (!check.valid) {
          return sendJson(res, 400, { error: check.reason });
        }

        const rawDoc = await readRawDataFile(dataFilePath, demoSeedFile);
        let plainState;
        if (isEncryptedEnvelope(rawDoc)) {
          const verifyPass = currentPassword || (sessionSecretBuf ? sessionSecretBuf.toString('utf8') : '');
          if (!verifyPass) {
            return sendJson(res, 401, { error: 'Current master password is required to change password.' });
          }
          try {
            plainState = sanitizeState(decryptLedger(rawDoc, verifyPass));
          } catch (err) {
            if (err instanceof InvalidPasswordError) {
              return sendJson(res, 401, { error: 'Current master password is incorrect.' });
            }
            throw err;
          }
        } else {
          plainState = sanitizeState(rawDoc);
        }

        setSessionSecret(newPassword);
        await persistLedgerState(plainState);
        return sendJson(res, 200, { encrypted: true, unlocked: true, state: plainState });
      }

      if (pathname === '/api/vault/disable' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const password = typeof body?.password === 'string' ? body.password : '';
        const rawDoc = await readRawDataFile(dataFilePath, demoSeedFile);

        if (!isEncryptedEnvelope(rawDoc)) {
          clearSessionSecret();
          return sendJson(res, 200, { encrypted: false, unlocked: true, state: sanitizeState(rawDoc) });
        }

        try {
          const plainState = sanitizeState(decryptLedger(rawDoc, password));
          clearSessionSecret();
          await writeRawFile(dataFilePath, plainState);
          return sendJson(res, 200, { encrypted: false, unlocked: true, state: plainState });
        } catch (err) {
          if (err instanceof InvalidPasswordError) {
            return sendJson(res, 401, { error: 'Incorrect master password.' });
          }
          throw err;
        }
      }

      if (pathname === '/api/vault/export-encrypted' && req.method === 'GET') {
        const rawDoc = await readRawDataFile(dataFilePath, demoSeedFile);
        if (!isEncryptedEnvelope(rawDoc)) {
          return sendJson(res, 400, { error: 'Vault encryption is not enabled.' });
        }
        return sendJson(res, 200, rawDoc);
      }

      if (pathname === '/api/vault/import-encrypted' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const envelope = body?.envelope;
        const password = typeof body?.password === 'string' ? body.password : '';
        if (!isEncryptedEnvelope(envelope)) {
          return sendJson(res, 400, { error: 'Invalid encrypted backup envelope.' });
        }
        let plainState;
        try {
          plainState = sanitizeState(decryptLedger(envelope, password));
        } catch (err) {
          if (err instanceof InvalidPasswordError) {
            return sendJson(res, 401, { error: 'Incorrect master password for backup file.' });
          }
          throw err;
        }

        const status = await getVaultStatus();
        if (status.encrypted && !status.unlocked) {
          return sendJson(res, 423, { error: 'Unlock the current vault before importing.' });
        }

        await persistLedgerState(plainState);
        return sendJson(res, 200, { encrypted: status.encrypted, unlocked: true, state: plainState });
      }

      if (pathname === '/api/state' && req.method === 'GET') {
        const status = await getVaultStatus();
        if (status.encrypted && !status.unlocked) {
          return sendJson(res, 423, { error: 'Vault is locked. Enter master password to decrypt.', encrypted: true, unlocked: false });
        }
        if (status.encrypted) {
          const decrypted = decryptLedger(status.rawDoc, sessionSecretBuf);
          return sendJson(res, 200, sanitizeState(decrypted));
        }
        return sendJson(res, 200, sanitizeState(status.rawDoc));
      }

      if (pathname === '/api/state' && req.method === 'PUT') {
        const status = await getVaultStatus();
        if (status.encrypted && !status.unlocked) {
          return sendJson(res, 423, { error: 'Vault is locked. Enter master password first.', encrypted: true, unlocked: false });
        }
        const body = await readJsonBody(req);
        if (isEncryptedEnvelope(body)) {
          return sendJson(res, 400, { error: 'Encrypted backups must be imported via /api/vault/import-encrypted.' });
        }
        const nextState = sanitizeState(body);
        await persistLedgerState(nextState);
        return sendJson(res, 200, nextState);
      }

      if (pathname === '/api/reset' && req.method === 'POST') {
        const status = await getVaultStatus();
        if (status.encrypted && !status.unlocked) {
          return sendJson(res, 423, { error: 'Vault is locked. Enter master password first.', encrypted: true, unlocked: false });
        }
        const body = await readJsonBody(req);
        const mode = body?.mode === 'blank' ? 'blank' : 'demo';
        const nextState =
          mode === 'blank'
            ? sanitizeState({
                accountName: 'Primary Checking',
                checkingBalance: 0,
                safetyBuffer: 500,
                isDemoData: false,
                monthlyBudgetPlan: { monthlyIncomeTarget: 0, monthlyIncomeTargets: {}, items: [] },
                items: [],
              })
            : sanitizeState(createStarterState());
        await persistLedgerState(nextState);
        return sendJson(res, 200, nextState);
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method not allowed' });
      }

      let filePath = null;
      if (pathname.startsWith('/shared/')) {
        filePath = safeResolve(SHARED_DIR, pathname.slice('/shared/'.length));
      } else {
        const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
        filePath = safeResolve(PUBLIC_DIR, rel);
      }

      if (!filePath) {
        res.writeHead(403);
        return res.end('Forbidden');
      }

      const content = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      return res.end(req.method === 'HEAD' ? undefined : content);
    } catch (err) {
      const status = err.code === 'ENOENT' ? 404 : err instanceof SyntaxError ? 400 : 500;
      return sendJson(res, status, { error: status === 404 ? 'Not found' : err.message });
    }
  });

  server.on('close', clearSessionSecret);
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT) || 4173;
  const host = process.env.HOST || '127.0.0.1';
  const server = createAppServer();
  server.listen(port, host, () => {
    console.log(`Bank Balance Dashboard running at http://${host}:${port}`);
  });
}
