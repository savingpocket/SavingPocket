if (process.env.NODE_ENV !== 'production') {
  require('dotenv').config();
}

const path = require('path');
const express = require('express');
const cors = require('cors');
const { requireFirebaseAuth } = require('./server/auth/verifyFirebaseToken');
const { getEncryptionStatus } = require('./server/crypto/keyManager');
const financialStore = require('./server/services/financialStore');
const { handleFinancialChat } = require('./server/services/aiFinancialService');

const app = express();

// Restrictive CORS + security headers (COOP set to allow Google OAuth popups)
app.use(cors());
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  next();
});
app.use(express.json({ limit: '512kb' }));

// SECURITY: Never serve project root via express.static(__dirname) (would expose .env & server.js).
// Explicitly allowlist ONLY public frontend directories and index.html.
app.use('/src/package.json', (req, res) => res.status(404).end());
app.use('/src', express.static(path.join(__dirname, 'src'), { dotfiles: 'deny' }));
app.use('/assets', express.static(path.join(__dirname, 'assets'), { dotfiles: 'deny' }));

app.get('/', (req, res) => {
  res.sendFile('index.html', { root: __dirname });
});

app.get('/index.html', (req, res) => {
  res.sendFile('index.html', { root: __dirname });
});

app.get('/manifest.webmanifest', (req, res) => {
  res.type('application/manifest+json');
  res.sendFile('manifest.webmanifest', { root: __dirname });
});

app.get('/sw.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Service-Worker-Allowed', '/');
  res.type('application/javascript');
  res.sendFile('sw.js', { root: __dirname });
});

// Public Firebase Web Config (safe client-side web SDK keys only; never secrets)
app.get('/api/firebase-config', (req, res) => {
  const config = {
    apiKey: (process.env.VITE_FIREBASE_API_KEY || '').trim(),
    authDomain: (process.env.VITE_FIREBASE_AUTH_DOMAIN || '').trim(),
    projectId: (process.env.VITE_FIREBASE_PROJECT_ID || '').trim(),
    storageBucket: (process.env.VITE_FIREBASE_STORAGE_BUCKET || '').trim(),
    messagingSenderId: (process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim(),
    appId: (process.env.VITE_FIREBASE_APP_ID || '').trim()
  };
  const configured = Boolean(config.apiKey && config.projectId && config.appId);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ configured, config });
});

// Safe health & security posture endpoint (exposes zero secrets/keys)
app.get('/api/health', (req, res) => {
  const enc = getEncryptionStatus();
  res.json({
    ok: true,
    firebaseConfigured: Boolean(
      process.env.VITE_FIREBASE_API_KEY &&
      process.env.VITE_FIREBASE_PROJECT_ID &&
      process.env.VITE_FIREBASE_APP_ID
    ),
    aiConfigured: Boolean(process.env.GEMINI_API_KEY),
    encryption: {
      configured: enc.configured,
      algorithm: enc.algorithm,
      activeKeyVersion: enc.activeKeyVersion,
      keyManagementMode: enc.keyManagementMode
    }
  });
});

function handleApiError(res, error, fallbackMsg = 'Terjadi kesalahan pada server.') {
  const status =
    error.code === 'ENCRYPTION_NOT_CONFIGURED'
      ? 503
      : error.code === 'CROSS_USER_FORBIDDEN'
        ? 403
        : error.status || 500;

  // Log ONLY non-sensitive metadata (never financial payloads, tokens, or keys)
  console.error(`[API Error] status=${status} code=${error.code || 'INTERNAL'} msg=${error.message}`);

  return res.status(status).json({
    error: error.message || fallbackMsg,
    code: error.code || 'INTERNAL_ERROR',
    ...(Array.isArray(error.details) ? { details: error.details } : {})
  });
}

/* =======================================================
   AUTHENTICATED & ENCRYPTED FINANCIAL DATA ENDPOINTS
   ======================================================= */

app.get('/api/finance/bootstrap', requireFirebaseAuth, async (req, res) => {
  try {
    const data = await financialStore.loadUserFinancialState(req.user.uid, req.user.idToken);
    res.setHeader('Cache-Control', 'no-store');
    res.json(data);
  } catch (error) {
    handleApiError(res, error, 'Gagal memuat data keuangan terenkripsi.');
  }
});

app.put('/api/finance/onboarding', requireFirebaseAuth, async (req, res) => {
  try {
    const data = await financialStore.saveOnboardingComplete(req.user.uid, req.user.idToken, req.body || {});
    res.json(data);
  } catch (error) {
    handleApiError(res, error, 'Gagal menyimpan data onboarding.');
  }
});

app.put('/api/finance/budgets', requireFirebaseAuth, async (req, res) => {
  try {
    const data = await financialStore.saveBudgets(req.user.uid, req.user.idToken, req.body || {});
    res.json(data);
  } catch (error) {
    handleApiError(res, error, 'Gagal menyimpan alokasi budget.');
  }
});

app.post('/api/finance/transactions', requireFirebaseAuth, async (req, res) => {
  try {
    const result = await financialStore.createTransaction(req.user.uid, req.user.idToken, req.body || {});
    res.status(201).json(result);
  } catch (error) {
    handleApiError(res, error, 'Gagal menambahkan transaksi.');
  }
});

app.put('/api/finance/transactions/:id', requireFirebaseAuth, async (req, res) => {
  try {
    const state = await financialStore.updateTransaction(
      req.user.uid,
      req.user.idToken,
      req.params.id,
      req.body || {}
    );
    res.json(state);
  } catch (error) {
    handleApiError(res, error, 'Gagal memperbarui transaksi.');
  }
});

app.delete('/api/finance/transactions/:id', requireFirebaseAuth, async (req, res) => {
  try {
    const state = await financialStore.deleteTransaction(req.user.uid, req.user.idToken, req.params.id);
    res.json(state);
  } catch (error) {
    handleApiError(res, error, 'Gagal menghapus transaksi.');
  }
});

app.post('/api/finance/transactions/monthly-reset', requireFirebaseAuth, async (req, res) => {
  try {
    const state = await financialStore.performMonthlyIncomeReset(req.user.uid, req.user.idToken, req.body || {});
    res.json(state);
  } catch (error) {
    handleApiError(res, error, 'Gagal melakukan reset pemasukan bulanan.');
  }
});

app.post('/api/finance/goals', requireFirebaseAuth, async (req, res) => {
  try {
    const state = await financialStore.createGoal(req.user.uid, req.user.idToken, req.body || {});
    res.status(201).json(state);
  } catch (error) {
    handleApiError(res, error, 'Gagal menambahkan target tabungan.');
  }
});

app.post('/api/finance/goals/:id/fund', requireFirebaseAuth, async (req, res) => {
  try {
    const state = await financialStore.addGoalFund(
      req.user.uid,
      req.user.idToken,
      req.params.id,
      req.body || {}
    );
    res.json(state);
  } catch (error) {
    handleApiError(res, error, 'Gagal menambah dana target.');
  }
});

app.delete('/api/finance/goals/:id', requireFirebaseAuth, async (req, res) => {
  try {
    const state = await financialStore.deleteGoal(req.user.uid, req.user.idToken, req.params.id);
    res.json(state);
  } catch (error) {
    handleApiError(res, error, 'Gagal menghapus target tabungan.');
  }
});

app.post('/api/finance/reset', requireFirebaseAuth, async (req, res) => {
  try {
    const state = await financialStore.resetUserFinancialData(req.user.uid, req.user.idToken);
    res.json(state);
  } catch (error) {
    handleApiError(res, error, 'Gagal mereset data keuangan.');
  }
});

/* =======================================================
   AUTHENTICATED AI FINANCIAL ASSISTANT ENDPOINTS
   ======================================================= */

app.get('/api/ai/history', requireFirebaseAuth, async (req, res) => {
  try {
    const data = await financialStore.loadUserFinancialState(req.user.uid, req.user.idToken);
    res.json({
      history: data.aiContext?.conversationHistory || [],
      syncedAt: data.aiContext?.syncedAt || null,
      hasOnboardingContext: Boolean(data.onboarding)
    });
  } catch (error) {
    handleApiError(res, error, 'Gagal memuat riwayat percakapan AI.');
  }
});

async function aiChatHandler(req, res) {
  try {
    const { userPrompt, message } = req.body || {};
    const result = await handleFinancialChat({
      uid: req.user.uid,
      idToken: req.user.idToken,
      userPrompt: userPrompt ?? message
    });
    res.json(result);
  } catch (error) {
    handleApiError(res, error, 'Terjadi kesalahan saat menghubungi SavingPocket AI.');
  }
}

app.post('/api/ai/chat', requireFirebaseAuth, aiChatHandler);
// Backward-compatible authenticated endpoint (ignores any client-supplied systemContext)
app.post('/api/chat', requireFirebaseAuth, aiChatHandler);

if (process.env.NODE_ENV !== 'production' && require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    const enc = getEncryptionStatus();
    console.log(`SavingPocket server running on http://localhost:${PORT} (encryption=${enc.configured ? enc.activeKeyVersion : 'NOT_CONFIGURED'})`);
  });
}

module.exports = app;
