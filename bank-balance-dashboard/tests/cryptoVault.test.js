import test from 'node:test';
import assert from 'node:assert/strict';
import {
  InvalidPasswordError,
  decryptLedger,
  encryptLedger,
  isEncryptedEnvelope,
  validateMasterPassword,
} from '../src/cryptoVault.js';

test('encryptLedger uses unique one-time salt, DEK, and IVs per encryption and round-trips cleanly', () => {
  const sample = {
    accountName: 'Primary Checking',
    checkingBalance: 5400,
    items: [{ id: 'cc11', name: 'Credit Card (11th)', amount: 1000 }],
  };
  const password = 'CorrectHorseBattery99!';

  const env1 = encryptLedger(sample, password, { N: 1024 });
  const env2 = encryptLedger(sample, password, { N: 1024 });

  assert.equal(isEncryptedEnvelope(env1), true);
  assert.equal(isEncryptedEnvelope(env2), true);

  // Every encryption must use fresh one-time cryptographic parameters
  assert.notEqual(env1.kdf.salt, env2.kdf.salt);
  assert.notEqual(env1.wrappedDek, env2.wrappedDek);
  assert.notEqual(env1.wrapIv, env2.wrapIv);
  assert.notEqual(env1.dataIv, env2.dataIv);
  assert.notEqual(env1.ciphertext, env2.ciphertext);

  // No plaintext PII in serialized envelope
  const raw = JSON.stringify(env1);
  assert.equal(raw.includes('Primary Checking'), false);
  assert.equal(raw.includes('Credit Card'), false);

  assert.deepEqual(decryptLedger(env1, password), sample);
  assert.deepEqual(decryptLedger(env2, password), sample);
});

test('decryptLedger rejects wrong password and tampered ciphertext or auth tag', () => {
  const sample = { checkingBalance: 4200, items: [] };
  const env = encryptLedger(sample, 'StrongMasterPass!1', { N: 1024 });

  assert.throws(() => decryptLedger(env, 'WrongPassword!1'), InvalidPasswordError);

  const tamperedCipher = {
    ...env,
    ciphertext: Buffer.from('tampered-data').toString('base64'),
  };
  assert.throws(() => decryptLedger(tamperedCipher, 'StrongMasterPass!1'), InvalidPasswordError);

  const tamperedDek = {
    ...env,
    wrappedDek: Buffer.alloc(32, 7).toString('base64'),
  };
  assert.throws(() => decryptLedger(tamperedDek, 'StrongMasterPass!1'), InvalidPasswordError);
});

test('validateMasterPassword enforces minimum 8 characters', () => {
  assert.equal(validateMasterPassword('short').valid, false);
  assert.equal(validateMasterPassword('longenough1').valid, true);
});
