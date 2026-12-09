/**
 * Cryptographic Firebase ID Token Verification Middleware
 *
 * Verifies Firebase Auth JWTs using Google's official public X.509 certificates
 * (RS256) per Firebase Auth specification:
 * https://firebase.google.com/docs/auth/admin/verify-id-tokens#verify_id_tokens_using_a_third-party_jwt_library
 */

const crypto = require('crypto');

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts = null;
let cachedCertsExpiryMs = 0;

function base64UrlDecode(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

async function fetchGooglePublicCerts(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && now < cachedCertsExpiryMs) {
    return cachedCerts;
  }

  const response = await fetch(GOOGLE_CERTS_URL, {
    headers: { Accept: 'application/json' }
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch Firebase public signing certificates (HTTP ${response.status}).`);
  }

  const cacheControl = response.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, parseInt(maxAgeMatch[1], 10)) : 3600;

  cachedCerts = await response.json();
  cachedCertsExpiryMs = now + maxAgeSec * 1000;
  return cachedCerts;
}

/**
 * Verifies a Firebase ID token string and returns the decoded verified user claims.
 */
async function verifyFirebaseIdToken(idToken, expectedProjectId) {
  if (!idToken || typeof idToken !== 'string') {
    const err = new Error('Token autentikasi tidak ditemukan.');
    err.code = 'AUTH_MISSING_TOKEN';
    throw err;
  }

  const projectId = (expectedProjectId || process.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (!projectId) {
    const err = new Error('VITE_FIREBASE_PROJECT_ID belum dikonfigurasi di server.');
    err.code = 'AUTH_SERVER_MISCONFIGURED';
    throw err;
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    const err = new Error('Format token autentikasi tidak valid.');
    err.code = 'AUTH_INVALID_FORMAT';
    throw err;
  }

  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
  } catch (_) {
    const err = new Error('Token autentikasi rusak atau tidak dapat dibaca.');
    err.code = 'AUTH_DECODE_ERROR';
    throw err;
  }

  if (header.alg !== 'RS256' || !header.kid) {
    const err = new Error('Algoritma tanda tangan token tidak valid.');
    err.code = 'AUTH_INVALID_ALG';
    throw err;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const clockSkewSec = 300; // 5 min tolerance

  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    const err = new Error('Sesi autentikasi telah kedaluwarsa. Silakan login ulang.');
    err.code = 'AUTH_TOKEN_EXPIRED';
    throw err;
  }

  if (typeof payload.iat !== 'number' || payload.iat > nowSec + clockSkewSec) {
    const err = new Error('Waktu penerbitan token tidak valid.');
    err.code = 'AUTH_INVALID_IAT';
    throw err;
  }

  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + clockSkewSec) {
    const err = new Error('Waktu autentikasi token tidak valid.');
    err.code = 'AUTH_INVALID_AUTH_TIME';
    throw err;
  }

  if (payload.aud !== projectId) {
    const err = new Error('Audience token tidak cocok dengan proyek Firebase.');
    err.code = 'AUTH_INVALID_AUD';
    throw err;
  }

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload.iss !== expectedIssuer) {
    const err = new Error('Issuer token tidak valid.');
    err.code = 'AUTH_INVALID_ISS';
    throw err;
  }

  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
    const err = new Error('Subject (UID) token tidak valid.');
    err.code = 'AUTH_INVALID_SUB';
    throw err;
  }

  let certs = await fetchGooglePublicCerts(false);
  let pemCert = certs[header.kid];
  if (!pemCert) {
    certs = await fetchGooglePublicCerts(true);
    pemCert = certs[header.kid];
  }

  if (!pemCert) {
    const err = new Error('Kunci verifikasi token tidak dikenali.');
    err.code = 'AUTH_UNKNOWN_KID';
    throw err;
  }

  const signedContent = `${parts[0]}.${parts[1]}`;
  const signature = base64UrlDecode(parts[2]);

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(signedContent);
  verifier.end();

  const isSignatureValid = verifier.verify(pemCert, signature);
  if (!isSignatureValid) {
    const err = new Error('Tanda tangan token autentikasi tidak valid.');
    err.code = 'AUTH_INVALID_SIGNATURE';
    throw err;
  }

  const signInProvider = payload.firebase?.sign_in_provider || 'unknown';
  if (signInProvider === 'password' && payload.email_verified === false) {
    const err = new Error('Email akun belum terverifikasi.');
    err.code = 'AUTH_EMAIL_UNVERIFIED';
    throw err;
  }

  return {
    uid: payload.sub,
    email: payload.email || null,
    emailVerified: Boolean(payload.email_verified),
    phoneNumber: payload.phone_number || null,
    name: payload.name || null,
    picture: payload.picture || null,
    provider: signInProvider
  };
}

/**
 * Express middleware enforcing Firebase Authentication on protected routes.
 */
async function requireFirebaseAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Autentikasi diperlukan. Sertakan Bearer Firebase ID Token.',
        code: 'AUTH_REQUIRED'
      });
    }

    const idToken = authHeader.slice(7).trim();
    const verifiedUser = await verifyFirebaseIdToken(idToken);
    req.user = { ...verifiedUser, idToken };
    return next();
  } catch (err) {
    const status = err.code === 'AUTH_EMAIL_UNVERIFIED' ? 403 : 401;
    return res.status(status).json({
      error: err.message || 'Token autentikasi tidak valid.',
      code: err.code || 'AUTH_FAILED'
    });
  }
}

module.exports = {
  verifyFirebaseIdToken,
  requireFirebaseAuth
};
