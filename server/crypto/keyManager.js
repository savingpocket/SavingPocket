/**
 * Application-Level Encryption & Key Management Module (AES-256-GCM + HKDF-SHA256)
 *
 * Security boundaries:
 * - Keys are loaded exclusively from server environment variables (or managed KMS hook).
 * - Encryption keys are NEVER exposed to frontend JavaScript or stored alongside ciphertext.
 * - Uses per-user derived 256-bit keys via HKDF-SHA256 + unique 96-bit random IV per encryption
 *   + Additional Authenticated Data (AAD) bound to `${uid}:${contextPath}` to prevent ciphertext swapping.
 * - Supports seamless key rotation via ENCRYPTION_KEY_RING + ENCRYPTION_ACTIVE_KEY_VERSION.
 * - Fails closed if no valid 32-byte key is configured (no hardcoded fallback keys).
 *
 * Note: This is server-side application-level encryption, NOT end-to-end encryption (E2EE),
 * because the authenticated backend must decrypt authorized records for server-side AI processing.
 */

const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12; // 96-bit nonce (NIST SP 800-38D recommended for GCM)
const AUTH_TAG_LENGTH_BYTES = 16; // 128-bit auth tag
const KEY_LENGTH_BYTES = 32; // 256-bit key

function decodeRawKey(rawValue, label) {
  if (!rawValue || typeof rawValue !== 'string') {
    throw new Error(`Invalid encryption key format for ${label}.`);
  }
  const trimmed = rawValue.trim();

  // Support 64-char hex or base64 encoding for 32-byte keys
  let buf;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    buf = Buffer.from(trimmed, 'hex');
  } else {
    buf = Buffer.from(trimmed, 'base64');
  }

  if (buf.length !== KEY_LENGTH_BYTES) {
    throw new Error(`Encryption key ${label} must decode to exactly 32 bytes (256 bits).`);
  }
  return buf;
}

function loadKeyRing() {
  const ring = new Map();
  let activeVersion = (process.env.ENCRYPTION_ACTIVE_KEY_VERSION || '').trim();

  if (process.env.ENCRYPTION_KEY_RING) {
    let parsed;
    try {
      parsed = JSON.parse(process.env.ENCRYPTION_KEY_RING);
    } catch (_) {
      throw new Error('ENCRYPTION_KEY_RING must be valid JSON mapping key version IDs to 32-byte keys.');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('ENCRYPTION_KEY_RING must be a JSON object.');
    }

    for (const [ver, rawKey] of Object.entries(parsed)) {
      const cleanVer = String(ver).trim();
      if (!/^[a-zA-Z0-9_-]{1,32}$/.test(cleanVer)) {
        throw new Error(`Invalid key version identifier: ${cleanVer}`);
      }
      ring.set(cleanVer, decodeRawKey(rawKey, `ENCRYPTION_KEY_RING.${cleanVer}`));
    }
  }

  if (process.env.ENCRYPTION_MASTER_KEY) {
    const masterVer = activeVersion || 'v1';
    if (!ring.has(masterVer)) {
      ring.set(masterVer, decodeRawKey(process.env.ENCRYPTION_MASTER_KEY, 'ENCRYPTION_MASTER_KEY'));
    }
  }

  if (ring.size === 0) {
    return { configured: false, ring, activeVersion: null };
  }

  if (!activeVersion || !ring.has(activeVersion)) {
    const versions = Array.from(ring.keys());
    activeVersion = versions[versions.length - 1];
  }

  return { configured: true, ring, activeVersion };
}

function deriveUserKey(masterKeyBuffer, uid, keyVersion) {
  if (!uid || typeof uid !== 'string') {
    throw new Error('Authenticated UID is required for key derivation.');
  }
  const salt = Buffer.from(`savingpocket:uid:${uid}`, 'utf8');
  const info = Buffer.from(`savingpocket:aes-256-gcm:${keyVersion}`, 'utf8');
  return Buffer.from(crypto.hkdfSync('sha256', masterKeyBuffer, salt, info, KEY_LENGTH_BYTES));
}

function buildAad(uid, contextPath, keyVersion) {
  return Buffer.from(`sp:${uid}:${contextPath}:${keyVersion}`, 'utf8');
}

function getEncryptionStatus() {
  try {
    const { configured, ring, activeVersion } = loadKeyRing();
    return {
      configured,
      algorithm: ALGORITHM,
      activeKeyVersion: activeVersion,
      availableKeyVersions: Array.from(ring.keys()),
      kmsConfigured: Boolean(process.env.KMS_KEY_RESOURCE_NAME),
      keyManagementMode: process.env.KMS_KEY_RESOURCE_NAME
        ? 'kms-hook-plus-env-keyring'
        : 'env-master-key-hkdf'
    };
  } catch (err) {
    return {
      configured: false,
      algorithm: ALGORITHM,
      activeKeyVersion: null,
      availableKeyVersions: [],
      kmsConfigured: Boolean(process.env.KMS_KEY_RESOURCE_NAME),
      error: err.message
    };
  }
}

/**
 * Encrypts a JSON-serializable financial payload with AES-256-GCM.
 */
function encryptPayload(uid, contextPath, plainData) {
  const { configured, ring, activeVersion } = loadKeyRing();
  if (!configured || !activeVersion) {
    const err = new Error('Server encryption key is not configured. Set ENCRYPTION_MASTER_KEY or ENCRYPTION_KEY_RING.');
    err.code = 'ENCRYPTION_NOT_CONFIGURED';
    throw err;
  }

  const masterKey = ring.get(activeVersion);
  const derivedKey = deriveUserKey(masterKey, uid, activeVersion);
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const aad = buildAad(uid, contextPath, activeVersion);

  const cipher = crypto.createCipheriv(ALGORITHM, derivedKey, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES
  });
  cipher.setAAD(aad);

  const plaintextBuffer = Buffer.from(JSON.stringify(plainData), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintextBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // Zero out derived key buffer after use
  derivedKey.fill(0);

  return {
    __enc: 1,
    alg: ALGORITHM,
    kid: activeVersion,
    iv: iv.toString('base64'),
    tag: authTag.toString('base64'),
    ct: ciphertext.toString('base64')
  };
}

/**
 * Decrypts an AES-256-GCM envelope. Supports decrypting historical key versions in ENCRYPTION_KEY_RING.
 */
function decryptPayload(uid, contextPath, envelope) {
  if (!envelope || typeof envelope !== 'object' || envelope.__enc !== 1) {
    const err = new Error('Invalid encrypted payload envelope.');
    err.code = 'INVALID_ENVELOPE';
    throw err;
  }

  const { configured, ring } = loadKeyRing();
  if (!configured) {
    const err = new Error('Server encryption key is not configured.');
    err.code = 'ENCRYPTION_NOT_CONFIGURED';
    throw err;
  }

  const keyVersion = String(envelope.kid || '');
  const masterKey = ring.get(keyVersion);
  if (!masterKey) {
    const err = new Error(`Decryption key version "${keyVersion}" is not available in key ring.`);
    err.code = 'KEY_VERSION_UNAVAILABLE';
    throw err;
  }

  if (envelope.alg !== ALGORITHM) {
    const err = new Error(`Unsupported encryption algorithm: ${envelope.alg}`);
    err.code = 'UNSUPPORTED_ALGORITHM';
    throw err;
  }

  const derivedKey = deriveUserKey(masterKey, uid, keyVersion);
  try {
    const iv = Buffer.from(envelope.iv, 'base64');
    const authTag = Buffer.from(envelope.tag, 'base64');
    const ciphertext = Buffer.from(envelope.ct, 'base64');

    if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
      throw new Error('Malformed IV or authentication tag.');
    }

    const decipher = crypto.createDecipheriv(ALGORITHM, derivedKey, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES
    });
    decipher.setAAD(buildAad(uid, contextPath, keyVersion));
    decipher.setAuthTag(authTag);

    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return JSON.parse(plaintext);
  } catch (err) {
    const authErr = new Error('Failed to decrypt or verify integrity of financial record.');
    authErr.code = 'DECRYPTION_FAILED';
    throw authErr;
  } finally {
    derivedKey.fill(0);
  }
}

/**
 * Returns true if the envelope was encrypted with a retired key version and should be rotated.
 */
function needsKeyRotation(envelope) {
  if (!envelope || envelope.__enc !== 1) return false;
  const { configured, activeVersion } = loadKeyRing();
  return Boolean(configured && activeVersion && envelope.kid !== activeVersion);
}

/**
 * Rotates an encrypted envelope from an older key version to the active key version.
 */
function rotateEnvelope(uid, contextPath, envelope) {
  const plain = decryptPayload(uid, contextPath, envelope);
  return encryptPayload(uid, contextPath, plain);
}

/**
 * Generates a cryptographically secure 256-bit base64 key (utility for CLI/setup).
 */
function generateSecureKeyBase64() {
  return crypto.randomBytes(KEY_LENGTH_BYTES).toString('base64');
}

module.exports = {
  ALGORITHM,
  getEncryptionStatus,
  encryptPayload,
  decryptPayload,
  needsKeyRotation,
  rotateEnvelope,
  generateSecureKeyBase64
};
