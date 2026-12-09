const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const keyManager = require('../server/crypto/keyManager');
const { assertUserScopedPath } = require('../server/services/firestoreRest');
const { verifyFirebaseIdToken } = require('../server/auth/verifyFirebaseToken');
const { buildFinancialSystemInstruction } = require('../server/services/aiFinancialService');
const { computeFinancialSummary } = require('../server/services/financialStore');

async function loadBudgetEngine() {
  return import(pathToFileURL(path.join(__dirname, '../src/engine/budgetAllocationEngine.js')).href);
}

async function loadOnboardingEngine() {
  return import(pathToFileURL(path.join(__dirname, '../src/engine/onboardingEngine.js')).href);
}

/* =======================================================
   1. DYNAMIC BUDGET ALLOCATION ENGINE TESTS
   ======================================================= */
test('Budget Engine: handles allocation below 100%, exactly 100%, and over 100%', async () => {
  const engine = await loadBudgetEngine();
  const income = 5_000_000;

  // Below 100%
  const under = engine.evaluateAllocation(income, [
    { name: 'Makan', percentage: 40, locked: true, priority: 1 },
    { name: 'Investasi', percentage: 20, locked: false, priority: 2 }
  ]);
  assert.equal(under.totalPercentage, 60);
  assert.equal(under.totalAmount, 3_000_000);
  assert.equal(under.remainingPercentage, 40);
  assert.equal(under.remainingAmount, 2_000_000);
  assert.equal(under.isOverAllocated, false);

  // Exactly 100%
  const exact = engine.evaluateAllocation(income, [
    { name: 'Makan', percentage: 60, locked: true, priority: 1 },
    { name: 'Investasi', percentage: 25, locked: false, priority: 2 },
    { name: 'Dana Darurat', percentage: 15, locked: false, priority: 2 }
  ]);
  assert.equal(exact.totalPercentage, 100);
  assert.equal(exact.remainingPercentage, 0);
  assert.equal(exact.remainingAmount, 0);
  assert.equal(exact.isOverAllocated, false);

  // Over 100% (Prompt scenario: Food locked 80%, Investment 30%, Emergency 10% = 120%)
  const over = engine.evaluateAllocation(income, [
    { id: 'food', name: 'Makan', percentage: 80, locked: true, priority: 1 },
    { id: 'inv', name: 'Investasi', percentage: 30, locked: false, priority: 2 },
    { id: 'emg', name: 'Dana Darurat', percentage: 10, locked: false, priority: 2 }
  ]);
  assert.equal(over.totalPercentage, 120);
  assert.equal(over.excessPercentage, 20);
  assert.equal(over.excessAmount, 1_000_000);
  assert.equal(over.remainingAmount, 0); // Never negative
  assert.equal(over.remainingPercentage, 0); // Never negative
  assert.equal(over.availableForAdjustablePct, 20);
  assert.equal(over.isOverAllocated, true);
  assert.equal(over.canAutoRebalance, true);

  // Save validation MUST reject > 100%
  const saveCheck = engine.validateBudgetForSave(income, over.categories);
  assert.equal(saveCheck.valid, false);

  // Fair proportional rebalance: Food stays locked at 80% (Rp4,000,000);
  // remaining 20% (Rp1,000,000) splits 30:10 -> 15% (Rp750,000) & 5% (Rp250,000)
  const rebalanced = engine.rebalanceAdjustableCategories(income, over.categories, 'proportional');
  assert.equal(rebalanced.adjusted, true);
  assert.equal(rebalanced.isOverAllocated, false);
  assert.equal(rebalanced.totalPercentage, 100);
  assert.equal(rebalanced.totalAmount, 5_000_000);

  const food = rebalanced.categories.find((c) => c.id === 'food');
  const inv = rebalanced.categories.find((c) => c.id === 'inv');
  const emg = rebalanced.categories.find((c) => c.id === 'emg');

  assert.equal(food.percentage, 80);
  assert.equal(food.amount, 4_000_000);
  assert.equal(inv.percentage, 15);
  assert.equal(inv.amount, 750_000);
  assert.equal(emg.percentage, 5);
  assert.equal(emg.amount, 250_000);
  assert.ok(rebalanced.explanation.includes('proporsional'));
});

test('Budget Engine: never silently modifies locked categories & clamps invalid percentages', async () => {
  const engine = await loadBudgetEngine();
  const income = 4_000_000;

  // Locked categories exceeding 100% must NOT be silently changed
  const lockedOver = engine.rebalanceAdjustableCategories(income, [
    { name: 'Biaya Kos', percentage: 60, locked: true, priority: 1 },
    { name: 'Makan', percentage: 50, locked: true, priority: 2 },
    { name: 'Investasi', percentage: 10, locked: false, priority: 3 }
  ]);
  assert.equal(lockedOver.adjusted, false);
  assert.equal(lockedOver.lockedExceedsIncome, true);
  assert.equal(lockedOver.categories[0].percentage, 60);
  assert.equal(lockedOver.categories[1].percentage, 50);

  // Invalid negative / > 100% input clamping & immediate nominal sync
  const neg = engine.updateCategoryPercentage(income, [{ id: 'a', name: 'Makan', amount: 1_000_000 }], 'a', -25);
  assert.equal(neg.categories[0].percentage, 0);
  assert.equal(neg.categories[0].amount, 0);

  const updated = engine.updateCategoryPercentage(income, [{ id: 'a', name: 'Makan', amount: 0 }], 'a', 35);
  assert.equal(updated.categories[0].percentage, 35);
  assert.equal(updated.categories[0].amount, 1_400_000);
});

test('Budget Engine: housing anti-double-counting and removal when switching to Rumah Orang Tua', async () => {
  const engine = await loadBudgetEngine();
  const income = 5_000_000;

  // Existing user rent category "Sewa Kos" should be updated, NOT duplicated
  const existing = [
    { name: 'Sewa Kos', amount: 800_000, locked: false },
    { name: 'Makan', amount: 1_500_000, locked: true }
  ];
  const withRent = engine.applyHousingExpenseCategory(income, existing, {
    housing_type: 'Kos',
    pays_rent: true,
    monthly_rent: 1_200_000
  });
  assert.equal(withRent.categories.length, 2);
  assert.equal(withRent.categories[0].amount, 1_200_000);
  assert.equal(withRent.categories[0].locked, true);
  assert.equal(withRent.categories[0].isFixedHousing, true);

  // Switching to Rumah Orang Tua removes fixed housing expense cleanly
  const noRent = engine.applyHousingExpenseCategory(income, withRent.categories, {
    housing_type: 'Rumah Orang Tua',
    pays_rent: false,
    monthly_rent: 0
  });
  assert.equal(noRent.categories.length, 1);
  assert.equal(noRent.categories[0].name, 'Makan');
});

/* =======================================================
   2. CONDITIONAL HOUSING ONBOARDING TESTS
   ======================================================= */
test('Onboarding Engine: conditional housing steps, validation, and backward answer changes', async () => {
  const ob = await loadOnboardingEngine();

  // Case A: Rumah Orang Tua skips both rental steps
  let dataA = ob.applyOnboardingAnswer({}, 'housing_type', 'Rumah Orang Tua');
  let stepIdsA = ob.getActiveOnboardingSteps(dataA).map((s) => s.id);
  assert.equal(stepIdsA.includes('pays_rent'), false);
  assert.equal(stepIdsA.includes('monthly_rent'), false);
  assert.equal(dataA.pays_rent, false);
  assert.equal(dataA.monthly_rent, 0);

  // Case B: Kos -> Ya -> asks monthly_rent
  let dataB = ob.applyOnboardingAnswer({}, 'housing_type', 'Kos');
  let stepIdsB1 = ob.getActiveOnboardingSteps(dataB).map((s) => s.id);
  assert.equal(stepIdsB1.includes('pays_rent'), true);
  assert.equal(stepIdsB1.includes('monthly_rent'), false);

  dataB = ob.applyOnboardingAnswer(dataB, 'pays_rent_choice', 'Ya');
  let stepIdsB2 = ob.getActiveOnboardingSteps(dataB).map((s) => s.id);
  assert.equal(stepIdsB2.includes('monthly_rent'), true);

  // Validate monthly_rent step rejects 0 / invalid
  const rentStep = ob.getActiveOnboardingSteps(dataB).find((s) => s.id === 'monthly_rent');
  assert.notEqual(ob.validateOnboardingStep(rentStep, 0), '');
  assert.notEqual(ob.validateOnboardingStep(rentStep, -50000), '');
  assert.equal(ob.validateOnboardingStep(rentStep, 1_500_000), '');

  dataB = ob.applyOnboardingAnswer(dataB, 'monthly_rent', 1_500_000);
  const recB = ob.buildStructuredOnboardingRecord({ ...dataB, income: 5_000_000, mealCost: 25_000, mealFreq: '2 kali' });
  assert.equal(recB.housing_type, 'Kos');
  assert.equal(recB.pays_rent, true);
  assert.equal(recB.monthly_rent, 1_500_000);
  assert.ok(recB.updated_at);

  // Case C: Backward navigation changing Kos+Ya+1.5M -> Rumah Orang Tua clears rent cleanly
  const backChanged = ob.applyOnboardingAnswer(dataB, 'housing_type', 'Rumah Orang Tua');
  assert.equal(backChanged.pays_rent, false);
  assert.equal(backChanged.monthly_rent, 0);
  assert.equal(ob.getActiveOnboardingSteps(backChanged).some((s) => s.id === 'monthly_rent'), false);

  // Case D: Kontrak / Apartemen -> Tidak -> skips monthly_rent & sets 0
  let dataD = ob.applyOnboardingAnswer({}, 'housing_type', 'Apartemen');
  dataD = ob.applyOnboardingAnswer(dataD, 'pays_rent_choice', 'Tidak');
  assert.equal(dataD.pays_rent, false);
  assert.equal(dataD.monthly_rent, 0);
  assert.equal(ob.getActiveOnboardingSteps(dataD).some((s) => s.id === 'monthly_rent'), false);
});

/* =======================================================
   3. AES-256-GCM ENCRYPTION, KEY ROTATION & UID ISOLATION
   ======================================================= */
test('Encryption: AES-256-GCM round-trip, unique IVs, cross-UID rejection, tamper rejection, and key rotation', () => {
  const prevMaster = process.env.ENCRYPTION_MASTER_KEY;
  const prevRing = process.env.ENCRYPTION_KEY_RING;
  const prevActive = process.env.ENCRYPTION_ACTIVE_KEY_VERSION;

  try {
    const keyV1 = keyManager.generateSecureKeyBase64();
    const keyV2 = keyManager.generateSecureKeyBase64();

    // Fail-closed when unconfigured
    delete process.env.ENCRYPTION_MASTER_KEY;
    delete process.env.ENCRYPTION_KEY_RING;
    delete process.env.ENCRYPTION_ACTIVE_KEY_VERSION;
    assert.throws(() => keyManager.encryptPayload('uid_1', 'users/uid_1/budgets/current', { secret: 1 }), {
      code: 'ENCRYPTION_NOT_CONFIGURED'
    });

    // Configure v1
    process.env.ENCRYPTION_MASTER_KEY = keyV1;
    process.env.ENCRYPTION_ACTIVE_KEY_VERSION = 'v1';

    const payload = { income: 5_000_000, monthly_rent: 1_200_000, note: 'rahasia' };
    const env1 = keyManager.encryptPayload('uid_A', 'users/uid_A/onboarding/current', payload);
    const env2 = keyManager.encryptPayload('uid_A', 'users/uid_A/onboarding/current', payload);

    // Unique nonce per encryption
    assert.notEqual(env1.iv, env2.iv);
    assert.notEqual(env1.ct, env2.ct);
    assert.equal(env1.alg, 'aes-256-gcm');
    assert.equal(env1.kid, 'v1');

    // Authorized owner decrypt succeeds
    const decrypted = keyManager.decryptPayload('uid_A', 'users/uid_A/onboarding/current', env1);
    assert.deepEqual(decrypted, payload);

    // Cross-user decryption MUST fail
    assert.throws(() => keyManager.decryptPayload('uid_B', 'users/uid_A/onboarding/current', env1), {
      code: 'DECRYPTION_FAILED'
    });

    // Cross-document AAD swap MUST fail
    assert.throws(() => keyManager.decryptPayload('uid_A', 'users/uid_A/budgets/current', env1), {
      code: 'DECRYPTION_FAILED'
    });

    // Tampered ciphertext MUST fail authentication tag check
    const tampered = { ...env1, ct: Buffer.from('tampered-ciphertext').toString('base64') };
    assert.throws(() => keyManager.decryptPayload('uid_A', 'users/uid_A/onboarding/current', tampered), {
      code: 'DECRYPTION_FAILED'
    });

    // Key Rotation: v1 -> v2 via ENCRYPTION_KEY_RING
    delete process.env.ENCRYPTION_MASTER_KEY;
    process.env.ENCRYPTION_KEY_RING = JSON.stringify({ v1: keyV1, v2: keyV2 });
    process.env.ENCRYPTION_ACTIVE_KEY_VERSION = 'v2';

    assert.equal(keyManager.needsKeyRotation(env1), true);
    const decryptedFromOldKey = keyManager.decryptPayload('uid_A', 'users/uid_A/onboarding/current', env1);
    assert.deepEqual(decryptedFromOldKey, payload);

    const rotated = keyManager.rotateEnvelope('uid_A', 'users/uid_A/onboarding/current', env1);
    assert.equal(rotated.kid, 'v2');
    assert.equal(keyManager.needsKeyRotation(rotated), false);
    assert.deepEqual(keyManager.decryptPayload('uid_A', 'users/uid_A/onboarding/current', rotated), payload);
  } finally {
    if (prevMaster !== undefined) process.env.ENCRYPTION_MASTER_KEY = prevMaster;
    else delete process.env.ENCRYPTION_MASTER_KEY;
    if (prevRing !== undefined) process.env.ENCRYPTION_KEY_RING = prevRing;
    else delete process.env.ENCRYPTION_KEY_RING;
    if (prevActive !== undefined) process.env.ENCRYPTION_ACTIVE_KEY_VERSION = prevActive;
    else delete process.env.ENCRYPTION_ACTIVE_KEY_VERSION;
  }
});

/* =======================================================
   4. AI FINANCIAL CONTEXT & CROSS-USER GUARD TESTS
   ======================================================= */
test('AI Context: includes housing rent, dynamic budgets, actual spend, and explicitly marks missing fields', () => {
  const onboarding = {
    income: 5_000_000,
    housing_type: 'Kos',
    pays_rent: true,
    monthly_rent: 1_200_000,
    estimated_monthly_food: 1_500_000,
    invest_target_pct: 10,
    emergency_target_months: 6
  };
  const budgets = {
    monthlyIncome: 5_000_000,
    categories: [
      { id: 'rent', name: 'Biaya Kos', amount: 1_200_000, percentage: 24, locked: true, isFixedHousing: true, categoryType: 'housing' },
      { id: 'food', name: 'Makan', amount: 1_500_000, percentage: 30, locked: true, categoryType: 'essential' },
      { id: 'inv', name: 'Investasi', amount: 500_000, percentage: 10, locked: false, categoryType: 'investment' }
    ]
  };
  const transactions = [
    { id: 'tx1', type: 'income', amount: 5_000_000, category: 'Gaji', date: '2026-12-01T00:00:00Z' },
    { id: 'tx2', type: 'expense', amount: 1_200_000, category: 'Biaya Kos', date: '2026-12-02T00:00:00Z' }
  ];
  const summary = computeFinancialSummary({
    onboarding,
    budgets,
    transactions,
    goals: [],
    emergencyFund: { targetMonths: 6, targetAmount: 16_200_000, monthlyAllocation: 500_000 },
    investments: { targetPct: 10, monthlyAllocation: 500_000 }
  });

  const prompt = buildFinancialSystemInstruction({
    onboarding,
    budgets,
    transactions,
    goals: [],
    summary
  });

  assert.ok(prompt.includes('Biaya Kos'));
  assert.ok(prompt.includes('Rp 1.200.000'));
  assert.ok(prompt.includes('[TERKUNCI/PRIORITAS]'));
  assert.ok(prompt.includes('DATA YANG BELUM TERSEDIA'));
  assert.ok(prompt.includes('Status pekerjaan/aktivitas'));
});

test('Firestore Path Guard & Token Verification: blocks cross-user paths and forged tokens', async () => {
  assert.throws(() => assertUserScopedPath('userA', 'users/userB/budgets/current'), {
    code: 'CROSS_USER_FORBIDDEN'
  });
  assert.throws(() => assertUserScopedPath('userA', 'users/userA/../userB/budgets/current'));
  assert.equal(assertUserScopedPath('userA', 'users/userA/budgets/current'), 'users/userA/budgets/current');

  // Missing / malformed / expired JWTs must be rejected
  await assert.rejects(() => verifyFirebaseIdToken('', 'saving-pocket-3587f'), { code: 'AUTH_MISSING_TOKEN' });
  await assert.rejects(() => verifyFirebaseIdToken('not.a.jwt.with.four', 'saving-pocket-3587f'), { code: 'AUTH_INVALID_FORMAT' });

  const fakeHeader = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fake-kid' })).toString('base64url');
  const expiredPayload = Buffer.from(JSON.stringify({
    aud: 'saving-pocket-3587f',
    iss: 'https://securetoken.google.com/saving-pocket-3587f',
    sub: 'attacker_uid',
    iat: 1000,
    exp: 1001
  })).toString('base64url');
  const fakeSig = crypto.randomBytes(32).toString('base64url');
  await assert.rejects(
    () => verifyFirebaseIdToken(`${fakeHeader}.${expiredPayload}.${fakeSig}`, 'saving-pocket-3587f'),
    { code: 'AUTH_TOKEN_EXPIRED' }
  );
});

/* =======================================================
   5. EXPRESS SERVER SECURITY & AUTH HTTP INTEGRATION TESTS
   ======================================================= */
test('Express Server: blocks /.env & /server.js exposure, sets COOP popup header, enforces 401 on protected APIs', async () => {
  const app = require('../server');
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Sensitive files MUST NOT be served statically
    const envRes = await fetch(`${baseUrl}/.env`);
    assert.equal(envRes.status, 404);

    const serverJsRes = await fetch(`${baseUrl}/server.js`);
    assert.equal(serverJsRes.status, 404);

    const pkgRes = await fetch(`${baseUrl}/package.json`);
    assert.equal(pkgRes.status, 404);

    // 2. Public index.html & /src/* work with proper COOP header for Google Popup Auth
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    assert.equal(homeRes.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
    assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');

    const engineRes = await fetch(`${baseUrl}/src/engine/budgetAllocationEngine.js`);
    assert.equal(engineRes.status, 200);

    const srcPkgRes = await fetch(`${baseUrl}/src/package.json`);
    assert.equal(srcPkgRes.status, 404);

    // 3. Health endpoint reports status without leaking any key material
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    const healthText = JSON.stringify(healthJson);
    assert.equal(healthText.includes('ENCRYPTION_MASTER_KEY'), false);
    if (process.env.ENCRYPTION_MASTER_KEY) {
      assert.equal(healthText.includes(process.env.ENCRYPTION_MASTER_KEY), false);
    }

    // 4. Protected endpoints MUST reject unauthenticated & invalid-token requests with 401
    for (const [method, ep] of [
      ['GET', '/api/finance/bootstrap'],
      ['PUT', '/api/finance/onboarding'],
      ['PUT', '/api/finance/budgets'],
      ['POST', '/api/finance/transactions'],
      ['POST', '/api/ai/chat'],
      ['POST', '/api/chat']
    ]) {
      const unauth = await fetch(`${baseUrl}${ep}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(method !== 'GET' ? { body: JSON.stringify({}) } : {})
      });
      assert.equal(unauth.status, 401, `${method} ${ep} must require auth`);

      const badToken = await fetch(`${baseUrl}${ep}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer invalid.token.value'
        },
        ...(method !== 'GET' ? { body: JSON.stringify({}) } : {})
      });
      assert.equal(badToken.status, 401, `${method} ${ep} must reject invalid token`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
