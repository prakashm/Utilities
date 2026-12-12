import crypto from 'node:crypto';

export const DEFAULT_SCRYPT_PARAMS = {
  N: 65536,
  r: 8,
  p: 1,
  maxmem: 256 * 1024 * 1024,
};

const AAD_DEK = Buffer.from('bank-balance-dashboard:dek:v1', 'utf8');
const AAD_DATA = Buffer.from('bank-balance-dashboard:data:v1', 'utf8');

export class InvalidPasswordError extends Error {
  constructor(message = 'Invalid master password or corrupted encrypted data') {
    super(message);
    this.name = 'InvalidPasswordError';
  }
}

export function isEncryptedEnvelope(obj) {
  return Boolean(
    obj &&
      typeof obj === 'object' &&
      obj.encrypted === true &&
      obj.version === 1 &&
      typeof obj.ciphertext === 'string' &&
      typeof obj.wrappedDek === 'string'
  );
}

export function validateMasterPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    return { valid: false, reason: 'Master password must be at least 8 characters long.' };
  }
  return { valid: true };
}

function deriveKek(passwordInput, saltBuf, params = DEFAULT_SCRYPT_PARAMS) {
  const N = Number(params.N) || DEFAULT_SCRYPT_PARAMS.N;
  const r = Number(params.r) || DEFAULT_SCRYPT_PARAMS.r;
  const p = Number(params.p) || DEFAULT_SCRYPT_PARAMS.p;
  const maxmem = Number(params.maxmem) || DEFAULT_SCRYPT_PARAMS.maxmem;
  return crypto.scryptSync(passwordInput, saltBuf, 32, { N, r, p, maxmem });
}

/**
 * Encrypts a JSON-serializable ledger object using one-time envelope encryption:
 * - Fresh 256-bit random scrypt salt per write
 * - Fresh 256-bit random one-time Data Encryption Key (DEK) per write
 * - Fresh 96-bit random IVs for both DEK wrapping and payload encryption (AES-256-GCM)
 */
export function encryptLedger(stateObj, masterPassword, scryptOverrides = {}) {
  if (!masterPassword || (typeof masterPassword !== 'string' && !Buffer.isBuffer(masterPassword))) {
    throw new Error('Master password is required for encryption');
  }

  const N = Number(scryptOverrides.N) || DEFAULT_SCRYPT_PARAMS.N;
  const r = Number(scryptOverrides.r) || DEFAULT_SCRYPT_PARAMS.r;
  const p = Number(scryptOverrides.p) || DEFAULT_SCRYPT_PARAMS.p;
  const maxmem = Number(scryptOverrides.maxmem) || DEFAULT_SCRYPT_PARAMS.maxmem;

  const salt = crypto.randomBytes(32);
  const dek = crypto.randomBytes(32);
  const wrapIv = crypto.randomBytes(12);
  const dataIv = crypto.randomBytes(12);

  let kek = null;
  try {
    kek = deriveKek(masterPassword, salt, { N, r, p, maxmem });

    // Wrap the one-time DEK with the derived KEK
    const wrapCipher = crypto.createCipheriv('aes-256-gcm', kek, wrapIv);
    wrapCipher.setAAD(AAD_DEK);
    const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
    const wrapAuthTag = wrapCipher.getAuthTag();

    // Encrypt the ledger JSON with the one-time DEK
    const plaintext = Buffer.from(JSON.stringify(stateObj), 'utf8');
    const dataCipher = crypto.createCipheriv('aes-256-gcm', dek, dataIv);
    dataCipher.setAAD(AAD_DATA);
    const ciphertext = Buffer.concat([dataCipher.update(plaintext), dataCipher.final()]);
    const dataAuthTag = dataCipher.getAuthTag();

    return {
      encrypted: true,
      version: 1,
      cipher: 'aes-256-gcm',
      kdf: {
        algorithm: 'scrypt',
        N,
        r,
        p,
        salt: salt.toString('base64'),
      },
      wrapIv: wrapIv.toString('base64'),
      wrapAuthTag: wrapAuthTag.toString('base64'),
      wrappedDek: wrappedDek.toString('base64'),
      dataIv: dataIv.toString('base64'),
      dataAuthTag: dataAuthTag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      updatedAt: new Date().toISOString(),
    };
  } finally {
    dek.fill(0);
    if (kek) kek.fill(0);
  }
}

/**
 * Decrypts a stored encrypted ledger envelope using the master password.
 * Throws InvalidPasswordError if the password is wrong or the envelope was tampered with.
 */
export function decryptLedger(envelope, masterPassword) {
  if (!isEncryptedEnvelope(envelope)) {
    throw new Error('Data is not a valid encrypted ledger envelope');
  }
  if (!masterPassword || (typeof masterPassword !== 'string' && !Buffer.isBuffer(masterPassword))) {
    throw new InvalidPasswordError('Master password is required');
  }

  const kdf = envelope.kdf || {};
  if (kdf.algorithm !== 'scrypt' || !kdf.salt || envelope.cipher !== 'aes-256-gcm') {
    throw new Error('Unsupported encryption parameters');
  }

  const salt = Buffer.from(kdf.salt, 'base64');
  const wrapIv = Buffer.from(envelope.wrapIv, 'base64');
  const wrapAuthTag = Buffer.from(envelope.wrapAuthTag, 'base64');
  const wrappedDek = Buffer.from(envelope.wrappedDek, 'base64');
  const dataIv = Buffer.from(envelope.dataIv, 'base64');
  const dataAuthTag = Buffer.from(envelope.dataAuthTag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');

  let kek = null;
  let dek = null;
  try {
    kek = deriveKek(masterPassword, salt, {
      N: kdf.N,
      r: kdf.r,
      p: kdf.p,
      maxmem: DEFAULT_SCRYPT_PARAMS.maxmem,
    });

    const unwrapDecipher = crypto.createDecipheriv('aes-256-gcm', kek, wrapIv);
    unwrapDecipher.setAAD(AAD_DEK);
    unwrapDecipher.setAuthTag(wrapAuthTag);
    dek = Buffer.concat([unwrapDecipher.update(wrappedDek), unwrapDecipher.final()]);

    const dataDecipher = crypto.createDecipheriv('aes-256-gcm', dek, dataIv);
    dataDecipher.setAAD(AAD_DATA);
    dataDecipher.setAuthTag(dataAuthTag);
    const plaintext = Buffer.concat([dataDecipher.update(ciphertext), dataDecipher.final()]);

    return JSON.parse(plaintext.toString('utf8'));
  } catch (err) {
    if (err instanceof InvalidPasswordError) throw err;
    throw new InvalidPasswordError();
  } finally {
    if (kek) kek.fill(0);
    if (dek) dek.fill(0);
  }
}
