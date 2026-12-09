/**
 * Encrypted Firebase Financial Data Store
 *
 * Manages all user-isolated Firestore subcollections under `users/{uid}/`:
 * - users/{uid}/onboarding/current
 * - users/{uid}/financial_profile/current
 * - users/{uid}/budgets/current
 * - users/{uid}/transactions/{txId}
 * - users/{uid}/savings_goals/{goalId}
 * - users/{uid}/investments/current
 * - users/{uid}/emergency_fund/current
 * - users/{uid}/ai_context/current
 *
 * All sensitive financial payloads are encrypted server-side with AES-256-GCM
 * before persisting to Firestore and decrypted server-side upon authorized owner reads.
 */

const path = require('path');
const { pathToFileURL } = require('url');
const crypto = require('crypto');
const firestore = require('./firestoreRest');
const keyManager = require('../crypto/keyManager');

let budgetEnginePromise = null;
let onboardingEnginePromise = null;

function getBudgetEngine() {
  if (!budgetEnginePromise) {
    const fileUrl = pathToFileURL(path.join(__dirname, '../../src/engine/budgetAllocationEngine.js')).href;
    budgetEnginePromise = import(fileUrl);
  }
  return budgetEnginePromise;
}

function getOnboardingEngine() {
  if (!onboardingEnginePromise) {
    const fileUrl = pathToFileURL(path.join(__dirname, '../../src/engine/onboardingEngine.js')).href;
    onboardingEnginePromise = import(fileUrl);
  }
  return onboardingEnginePromise;
}

function makeDocId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function wrapEncryptedDocument(uid, docPath, payload, metadata = {}) {
  const nowIso = new Date().toISOString();
  const encryptedData = keyManager.encryptPayload(uid, docPath, payload);
  return {
    uid,
    schemaVersion: 2,
    encKeyVersion: encryptedData.kid,
    encryptedData,
    createdAt: metadata.createdAt || nowIso,
    updatedAt: nowIso,
    ...metadata.extraFields
  };
}

function unwrapEncryptedDocument(uid, docPath, docWrapper) {
  if (!docWrapper || !docWrapper.data) return null;
  const raw = docWrapper.data;

  // Backward safety if an unencrypted legacy doc exists
  if (raw.encryptedData && raw.encryptedData.__enc === 1) {
    const payload = keyManager.decryptPayload(uid, docPath, raw.encryptedData);
    return {
      id: docWrapper.id,
      payload,
      createdAt: raw.createdAt || docWrapper.createTime || null,
      updatedAt: raw.updatedAt || docWrapper.updateTime || null,
      needsRotation: keyManager.needsKeyRotation(raw.encryptedData)
    };
  }
  return null;
}

function computeFinancialSummary({ onboarding, budgets, transactions, goals, emergencyFund, investments }) {
  const txList = Array.isArray(transactions) ? transactions : [];
  const categories = Array.isArray(budgets?.categories) ? budgets.categories : [];
  const incomeTotal = txList.filter((t) => t.type === 'income').reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const expenseTotal = txList.filter((t) => t.type === 'expense').reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const actualBalance = incomeTotal - expenseTotal;

  const spentByCategory = {};
  for (const t of txList) {
    if (t.type === 'expense') {
      spentByCategory[t.category] = (spentByCategory[t.category] || 0) + (Number(t.amount) || 0);
    }
  }

  let totalBudgeted = 0;
  let committedRemaining = 0;
  const categoryBreakdown = categories.map((cat) => {
    const budgetAmt = Number(cat.amount ?? cat.budget ?? 0);
    const spent = spentByCategory[cat.name] || 0;
    const remaining = Math.max(0, budgetAmt - spent);
    totalBudgeted += budgetAmt;
    committedRemaining += remaining;
    return {
      id: cat.id,
      name: cat.name,
      budget: budgetAmt,
      percentage: Number(cat.percentage || 0),
      locked: Boolean(cat.locked),
      priority: Number(cat.priority || 1),
      isFixedHousing: Boolean(cat.isFixedHousing),
      categoryType: cat.categoryType || 'lifestyle',
      spent,
      remaining,
      overspentBy: Math.max(0, spent - budgetAmt),
      utilizationPct: budgetAmt > 0 ? Math.round((spent / budgetAmt) * 100) : 0
    };
  });

  const monthlyIncome = Number(onboarding?.income || budgets?.monthlyIncome || 0);
  const rawUnallocated = actualBalance - committedRemaining;
  const unallocatedCash = Math.max(0, rawUnallocated);
  const budgetDeficit = Math.max(0, -rawUnallocated);
  const savingRatePct = incomeTotal > 0 ? Math.round(((incomeTotal - expenseTotal) / incomeTotal) * 100) : 0;

  const overspentCategories = categoryBreakdown.filter((c) => c.overspentBy > 0);
  const monthlyRent = onboarding?.pays_rent ? Number(onboarding?.monthly_rent || 0) : 0;

  return {
    monthlyIncome,
    actualTotalIncome: incomeTotal,
    actualTotalExpense: expenseTotal,
    actualBalance,
    totalBudgeted,
    committedRemaining,
    unallocatedCash,
    budgetDeficit,
    savingRatePct,
    monthlyRent,
    housingType: onboarding?.housing_type || null,
    paysRent: Boolean(onboarding?.pays_rent),
    categoryBreakdown,
    overspentCategories,
    goalsCount: (goals || []).length,
    emergencyTargetMonths: Number(emergencyFund?.targetMonths || onboarding?.emergency_target_months || 0),
    emergencyTargetAmount: Number(emergencyFund?.targetAmount || 0),
    emergencyMonthlyAllocation: Number(emergencyFund?.monthlyAllocation || 0),
    investmentMonthlyAllocation: Number(investments?.monthlyAllocation || 0),
    investmentTargetPct: Number(investments?.targetPct || onboarding?.invest_target_pct || 0),
    computedAt: new Date().toISOString()
  };
}

/**
 * Loads and decrypts the full isolated financial state for the authenticated UID.
 */
async function loadUserFinancialState(uid, idToken) {
  const base = `users/${uid}`;
  const [
    onboardingDoc,
    financialProfileDoc,
    budgetsDoc,
    txDocs,
    goalDocs,
    investmentsDoc,
    emergencyDoc,
    aiContextDoc
  ] = await Promise.all([
    firestore.getDocument(uid, idToken, `${base}/onboarding/current`),
    firestore.getDocument(uid, idToken, `${base}/financial_profile/current`),
    firestore.getDocument(uid, idToken, `${base}/budgets/current`),
    firestore.listCollection(uid, idToken, `${base}/transactions`),
    firestore.listCollection(uid, idToken, `${base}/savings_goals`),
    firestore.getDocument(uid, idToken, `${base}/investments/current`),
    firestore.getDocument(uid, idToken, `${base}/emergency_fund/current`),
    firestore.getDocument(uid, idToken, `${base}/ai_context/current`)
  ]);

  const onboardingWrap = unwrapEncryptedDocument(uid, `${base}/onboarding/current`, onboardingDoc);
  const financialProfileWrap = unwrapEncryptedDocument(uid, `${base}/financial_profile/current`, financialProfileDoc);
  const budgetsWrap = unwrapEncryptedDocument(uid, `${base}/budgets/current`, budgetsDoc);
  const investmentsWrap = unwrapEncryptedDocument(uid, `${base}/investments/current`, investmentsDoc);
  const emergencyWrap = unwrapEncryptedDocument(uid, `${base}/emergency_fund/current`, emergencyDoc);
  const aiContextWrap = unwrapEncryptedDocument(uid, `${base}/ai_context/current`, aiContextDoc);

  const onboarding = onboardingWrap?.payload || null;
  const financialProfile = financialProfileWrap?.payload || null;
  const budgets = budgetsWrap?.payload || null;
  const investments = investmentsWrap?.payload || null;
  const emergencyFund = emergencyWrap?.payload || null;
  const aiContext = aiContextWrap?.payload || null;

  const _docCreatedAt = {
    onboarding: onboardingWrap?.createdAt || null,
    financialProfile: financialProfileWrap?.createdAt || null,
    budgets: budgetsWrap?.createdAt || null,
    investments: investmentsWrap?.createdAt || null,
    emergencyFund: emergencyWrap?.createdAt || null,
    aiContext: aiContextWrap?.createdAt || null
  };

  const transactions = txDocs
    .map((doc) => {
      const unwrapped = unwrapEncryptedDocument(uid, `${base}/transactions/${doc.id}`, doc);
      if (!unwrapped) return null;
      return { ...unwrapped.payload, id: doc.id, createdAt: unwrapped.createdAt, updatedAt: unwrapped.updatedAt };
    })
    .filter(Boolean)
    .sort((a, b) => new Date(b.date || b.createdAt || 0).getTime() - new Date(a.date || a.createdAt || 0).getTime());

  const goals = goalDocs
    .map((doc) => {
      const unwrapped = unwrapEncryptedDocument(uid, `${base}/savings_goals/${doc.id}`, doc);
      if (!unwrapped) return null;
      return { ...unwrapped.payload, id: doc.id, createdAt: unwrapped.createdAt, updatedAt: unwrapped.updatedAt };
    })
    .filter(Boolean)
    .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());

  const summary = computeFinancialSummary({
    onboarding,
    budgets,
    transactions,
    goals,
    emergencyFund,
    investments
  });

  return {
    onboarding,
    financialProfile,
    budgets,
    transactions,
    goals,
    investments,
    emergencyFund,
    aiContext,
    summary,
    _docCreatedAt,
    encryption: keyManager.getEncryptionStatus()
  };
}

/**
 * Rebuilds and persists the encrypted `ai_context/current` snapshot while preserving chat history.
 */
async function syncAiContext(uid, idToken, existingState = null) {
  const state = existingState || (await loadUserFinancialState(uid, idToken));
  const base = `users/${uid}`;
  const aiPath = `${base}/ai_context/current`;

  const existingHistory = Array.isArray(state.aiContext?.conversationHistory)
    ? state.aiContext.conversationHistory.slice(-20)
    : [];

  const nextAiContext = {
    summary: state.summary,
    onboardingSnapshot: state.onboarding,
    budgetSnapshot: state.budgets,
    goalsSnapshot: state.goals,
    recentTransactions: (state.transactions || []).slice(0, 20),
    conversationHistory: existingHistory,
    syncedAt: new Date().toISOString()
  };

  await firestore.setDocument(
    uid,
    idToken,
    aiPath,
    wrapEncryptedDocument(uid, aiPath, nextAiContext, {
      createdAt: state._docCreatedAt?.aiContext || undefined
    })
  );

  return nextAiContext;
}

/**
 * Validates and atomically persists complete Onboarding + Financial Profile + Dynamic Budgets
 * + Investments + Emergency Fund + Initial Income Transaction + AI Context.
 */
async function saveOnboardingComplete(uid, idToken, body) {
  const budgetEngine = await getBudgetEngine();
  const onboardingEngine = await getOnboardingEngine();

  const structuredOnboarding = onboardingEngine.buildStructuredOnboardingRecord(body.raw || body.onboarding || {});
  if (!structuredOnboarding.income || structuredOnboarding.income <= 0) {
    const err = new Error('Pemasukan bulanan harus lebih dari Rp 0.');
    err.status = 400;
    throw err;
  }

  if (structuredOnboarding.pays_rent && (!structuredOnboarding.monthly_rent || structuredOnboarding.monthly_rent <= 0)) {
    const err = new Error('Nominal biaya tempat tinggal bulanan tidak valid.');
    err.status = 400;
    throw err;
  }

  const validation = budgetEngine.validateBudgetForSave(
    structuredOnboarding.income,
    body.categories || []
  );
  if (!validation.valid) {
    const err = new Error(validation.errors[0]);
    err.status = 400;
    err.details = validation.errors;
    throw err;
  }

  const evalRes = validation.evaluation;
  const nowIso = new Date().toISOString();
  const base = `users/${uid}`;

  const investCat = evalRes.categories.find((c) => c.categoryType === 'investment');
  const emergencyCat = evalRes.categories.find((c) => c.categoryType === 'emergency');
  const essentialMonthlyBase = evalRes.categories
    .filter((c) => c.categoryType === 'housing' || c.categoryType === 'essential')
    .reduce((s, c) => s + c.amount, 0) || structuredOnboarding.income;

  const budgetsPayload = {
    monthlyIncome: structuredOnboarding.income,
    categories: evalRes.categories,
    totalAmount: evalRes.totalAmount,
    totalPercentage: evalRes.totalPercentage,
    remainingAmount: evalRes.remainingAmount,
    remainingPercentage: evalRes.remainingPercentage,
    lockedAmount: evalRes.lockedAmount,
    lockedPercentage: evalRes.lockedPercentage,
    updatedAt: nowIso
  };

  const investmentsPayload = {
    targetPct: structuredOnboarding.invest_target_pct,
    monthlyAllocation: investCat ? investCat.amount : 0,
    percentage: investCat ? investCat.percentage : 0,
    updatedAt: nowIso
  };

  const emergencyPayload = {
    targetMonths: structuredOnboarding.emergency_target_months,
    monthlyEssentialBaseline: essentialMonthlyBase,
    targetAmount: structuredOnboarding.emergency_target_months * essentialMonthlyBase,
    monthlyAllocation: emergencyCat ? emergencyCat.amount : 0,
    percentage: emergencyCat ? emergencyCat.percentage : 0,
    currentSaved: 0,
    updatedAt: nowIso
  };

  const incomeCategories = Array.isArray(body.incomeCategories) && body.incomeCategories.length
    ? body.incomeCategories.map((c) => String(c).trim()).filter(Boolean)
    : ['Gaji', 'Jajan'];
  const expenseCategories = [...new Set(evalRes.categories.map((c) => c.name))];

  const financialProfilePayload = {
    monthlyIncome: structuredOnboarding.income,
    incomeSource: structuredOnboarding.income_source,
    incomeFrequency: structuredOnboarding.income_frequency,
    employmentStatus: structuredOnboarding.employment_status,
    housingType: structuredOnboarding.housing_type,
    paysRent: structuredOnboarding.pays_rent,
    monthlyRent: structuredOnboarding.monthly_rent,
    dependents: structuredOnboarding.dependents,
    incomeCategories,
    expenseCategories,
    updatedAt: nowIso
  };

  // Initial income transaction on fresh onboarding
  const initialTxId = makeDocId('tx');
  const initialTxPayload = {
    type: 'income',
    amount: structuredOnboarding.income,
    category: structuredOnboarding.income_source || 'Gaji',
    description: 'Pemasukan awal bulanan (Onboarding)',
    date: nowIso
  };

  const summary = computeFinancialSummary({
    onboarding: structuredOnboarding,
    budgets: budgetsPayload,
    transactions: [{ id: initialTxId, ...initialTxPayload }],
    goals: [],
    emergencyFund: emergencyPayload,
    investments: investmentsPayload
  });

  const aiContextPayload = {
    summary,
    onboardingSnapshot: structuredOnboarding,
    budgetSnapshot: budgetsPayload,
    goalsSnapshot: [],
    recentTransactions: [{ id: initialTxId, ...initialTxPayload }],
    conversationHistory: [],
    syncedAt: nowIso
  };

  const existingState = await loadUserFinancialState(uid, idToken);
  const existingCreated = existingState._docCreatedAt || {};

  const operations = [
    {
      type: 'set',
      path: `${base}/onboarding/current`,
      data: wrapEncryptedDocument(uid, `${base}/onboarding/current`, structuredOnboarding, {
        createdAt: existingCreated.onboarding || undefined,
        extraFields: { completed: true }
      })
    },
    {
      type: 'set',
      path: `${base}/financial_profile/current`,
      data: wrapEncryptedDocument(uid, `${base}/financial_profile/current`, financialProfilePayload, {
        createdAt: existingCreated.financialProfile || undefined
      })
    },
    {
      type: 'set',
      path: `${base}/budgets/current`,
      data: wrapEncryptedDocument(uid, `${base}/budgets/current`, budgetsPayload, {
        createdAt: existingCreated.budgets || undefined
      })
    },
    {
      type: 'set',
      path: `${base}/investments/current`,
      data: wrapEncryptedDocument(uid, `${base}/investments/current`, investmentsPayload, {
        createdAt: existingCreated.investments || undefined
      })
    },
    {
      type: 'set',
      path: `${base}/emergency_fund/current`,
      data: wrapEncryptedDocument(uid, `${base}/emergency_fund/current`, emergencyPayload, {
        createdAt: existingCreated.emergencyFund || undefined
      })
    },
    {
      type: 'set',
      path: `${base}/transactions/${initialTxId}`,
      data: wrapEncryptedDocument(uid, `${base}/transactions/${initialTxId}`, initialTxPayload, {
        extraFields: { type: 'income', dateIso: nowIso }
      })
    },
    {
      type: 'set',
      path: `${base}/ai_context/current`,
      data: wrapEncryptedDocument(uid, `${base}/ai_context/current`, aiContextPayload, {
        createdAt: existingCreated.aiContext || undefined
      })
    }
  ];

  await firestore.commitBatch(uid, idToken, operations);
  return loadUserFinancialState(uid, idToken);
}

/**
 * Validates and persists updated dynamic budget allocations (and syncs investments/emergency/AI context).
 */
async function saveBudgets(uid, idToken, body) {
  const budgetEngine = await getBudgetEngine();
  const currentState = await loadUserFinancialState(uid, idToken);
  const monthlyIncome = Number(body.monthlyIncome || currentState.onboarding?.income || currentState.budgets?.monthlyIncome || 0);

  const validation = budgetEngine.validateBudgetForSave(monthlyIncome, body.categories || []);
  if (!validation.valid) {
    const err = new Error(validation.errors[0]);
    err.status = 400;
    err.details = validation.errors;
    throw err;
  }

  const evalRes = validation.evaluation;
  const nowIso = new Date().toISOString();
  const base = `users/${uid}`;

  const budgetsPayload = {
    monthlyIncome,
    categories: evalRes.categories,
    totalAmount: evalRes.totalAmount,
    totalPercentage: evalRes.totalPercentage,
    remainingAmount: evalRes.remainingAmount,
    remainingPercentage: evalRes.remainingPercentage,
    lockedAmount: evalRes.lockedAmount,
    lockedPercentage: evalRes.lockedPercentage,
    updatedAt: nowIso
  };

  const investCat = evalRes.categories.find((c) => c.categoryType === 'investment');
  const emergencyCat = evalRes.categories.find((c) => c.categoryType === 'emergency');

  const updatedProfile = {
    ...(currentState.financialProfile || {}),
    monthlyIncome,
    expenseCategories: [...new Set([
      ...(Array.isArray(body.expenseCategories) ? body.expenseCategories : []),
      ...evalRes.categories.map((c) => c.name)
    ])],
    incomeCategories: Array.isArray(body.incomeCategories) && body.incomeCategories.length
      ? body.incomeCategories
      : (currentState.financialProfile?.incomeCategories || ['Gaji', 'Jajan']),
    updatedAt: nowIso
  };

  const updatedInvestments = {
    ...(currentState.investments || {}),
    monthlyAllocation: investCat ? investCat.amount : 0,
    percentage: investCat ? investCat.percentage : 0,
    updatedAt: nowIso
  };

  const updatedEmergency = {
    ...(currentState.emergencyFund || {}),
    monthlyAllocation: emergencyCat ? emergencyCat.amount : 0,
    percentage: emergencyCat ? emergencyCat.percentage : 0,
    updatedAt: nowIso
  };

  const existingCreated = currentState._docCreatedAt || {};
  const operations = [
    {
      type: 'set',
      path: `${base}/budgets/current`,
      data: wrapEncryptedDocument(uid, `${base}/budgets/current`, budgetsPayload, {
        createdAt: existingCreated.budgets || undefined
      })
    },
    {
      type: 'set',
      path: `${base}/financial_profile/current`,
      data: wrapEncryptedDocument(uid, `${base}/financial_profile/current`, updatedProfile, {
        createdAt: existingCreated.financialProfile || undefined
      })
    },
    {
      type: 'set',
      path: `${base}/investments/current`,
      data: wrapEncryptedDocument(uid, `${base}/investments/current`, updatedInvestments, {
        createdAt: existingCreated.investments || undefined
      })
    },
    {
      type: 'set',
      path: `${base}/emergency_fund/current`,
      data: wrapEncryptedDocument(uid, `${base}/emergency_fund/current`, updatedEmergency, {
        createdAt: existingCreated.emergencyFund || undefined
      })
    }
  ];

  // If category rename mapping was provided, atomically update affected transactions
  if (Array.isArray(body.renamedCategories) && body.renamedCategories.length) {
    for (const rename of body.renamedCategories) {
      if (!rename?.oldName || !rename?.newName || rename.oldName === rename.newName) continue;
      for (const tx of currentState.transactions) {
        if (tx.type === 'expense' && tx.category === rename.oldName) {
          const updatedTx = {
            type: tx.type,
            amount: tx.amount,
            category: rename.newName,
            description: tx.description || '',
            date: tx.date
          };
          operations.push({
            type: 'set',
            path: `${base}/transactions/${tx.id}`,
            data: wrapEncryptedDocument(uid, `${base}/transactions/${tx.id}`, updatedTx, {
              createdAt: tx.createdAt,
              extraFields: { type: tx.type, dateIso: tx.date }
            })
          });
        }
      }
    }
  }

  await firestore.commitBatch(uid, idToken, operations);
  const refreshed = await loadUserFinancialState(uid, idToken);
  await syncAiContext(uid, idToken, refreshed);
  return refreshed;
}

async function createTransaction(uid, idToken, body) {
  const type = body.type === 'income' ? 'income' : body.type === 'expense' ? 'expense' : null;
  const amount = Math.round(Number(body.amount));
  const category = String(body.category || '').trim();
  const description = String(body.description || '').trim().slice(0, 200);
  const date = body.date ? new Date(body.date).toISOString() : new Date().toISOString();

  if (!type || !Number.isFinite(amount) || amount <= 0 || !category) {
    const err = new Error('Data transaksi tidak valid (jenis, nominal > 0, dan kategori wajib diisi).');
    err.status = 400;
    throw err;
  }

  const currentState = await loadUserFinancialState(uid, idToken);
  if (type === 'expense' && amount > currentState.summary.actualBalance) {
    const err = new Error('Kapasitas saldo tidak mencukupi untuk pengeluaran ini.');
    err.status = 400;
    throw err;
  }

  const txId = makeDocId('tx');
  const txPath = `users/${uid}/transactions/${txId}`;
  const payload = { type, amount, category, description, date };

  await firestore.setDocument(
    uid,
    idToken,
    txPath,
    wrapEncryptedDocument(uid, txPath, payload, {
      extraFields: { type, dateIso: date }
    })
  );

  const refreshed = await loadUserFinancialState(uid, idToken);
  await syncAiContext(uid, idToken, refreshed);
  return { transaction: { id: txId, ...payload }, state: refreshed };
}

async function updateTransaction(uid, idToken, txId, body) {
  const cleanId = String(txId || '').trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{3,80}$/.test(cleanId)) {
    const err = new Error('ID transaksi tidak valid.');
    err.status = 400;
    throw err;
  }

  const txPath = `users/${uid}/transactions/${cleanId}`;
  const existingDoc = await firestore.getDocument(uid, idToken, txPath);
  const existing = unwrapEncryptedDocument(uid, txPath, existingDoc);
  if (!existing) {
    const err = new Error('Transaksi tidak ditemukan.');
    err.status = 404;
    throw err;
  }

  const amount = Math.round(Number(body.amount));
  const category = String(body.category || existing.payload.category).trim();
  if (!Number.isFinite(amount) || amount <= 0 || !category) {
    const err = new Error('Nominal dan kategori transaksi harus valid.');
    err.status = 400;
    throw err;
  }

  const updatedPayload = {
    ...existing.payload,
    amount,
    category,
    description: body.description !== undefined ? String(body.description).trim().slice(0, 200) : (existing.payload.description || '')
  };

  await firestore.setDocument(
    uid,
    idToken,
    txPath,
    wrapEncryptedDocument(uid, txPath, updatedPayload, {
      createdAt: existing.createdAt,
      extraFields: { type: updatedPayload.type, dateIso: updatedPayload.date }
    })
  );

  const refreshed = await loadUserFinancialState(uid, idToken);
  await syncAiContext(uid, idToken, refreshed);
  return refreshed;
}

async function deleteTransaction(uid, idToken, txId) {
  const cleanId = String(txId || '').trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{3,80}$/.test(cleanId)) {
    const err = new Error('ID transaksi tidak valid.');
    err.status = 400;
    throw err;
  }
  await firestore.deleteDocument(uid, idToken, `users/${uid}/transactions/${cleanId}`);
  const refreshed = await loadUserFinancialState(uid, idToken);
  await syncAiContext(uid, idToken, refreshed);
  return refreshed;
}

/**
 * Performs an atomic monthly rollover reset when a user records a new monthly income.
 */
async function performMonthlyIncomeReset(uid, idToken, body) {
  const amount = Math.round(Number(body.amount));
  const category = String(body.category || 'Gaji').trim();
  if (!Number.isFinite(amount) || amount <= 0) {
    const err = new Error('Nominal pemasukan bulanan harus > 0.');
    err.status = 400;
    throw err;
  }

  const currentState = await loadUserFinancialState(uid, idToken);
  const prevBalance = Math.max(0, currentState.summary.actualBalance);
  const base = `users/${uid}`;
  const nowIso = new Date().toISOString();

  const operations = [];

  // Delete old month transactions atomically
  for (const tx of currentState.transactions) {
    operations.push({ type: 'delete', path: `${base}/transactions/${tx.id}` });
  }

  // Carry over previous balance if > 0
  if (prevBalance > 0) {
    const rolloverId = makeDocId('tx_rollover');
    const rolloverPayload = {
      type: 'income',
      amount: prevBalance,
      category: 'Sisa Bulan Lalu',
      description: 'Rollover saldo bulan sebelumnya',
      date: new Date(Date.now() - 1000).toISOString()
    };
    operations.push({
      type: 'set',
      path: `${base}/transactions/${rolloverId}`,
      data: wrapEncryptedDocument(uid, `${base}/transactions/${rolloverId}`, rolloverPayload, {
        extraFields: { type: 'income', dateIso: rolloverPayload.date }
      })
    });
  }

  // Add new monthly income
  const newTxId = makeDocId('tx_income');
  const newTxPayload = {
    type: 'income',
    amount,
    category,
    description: 'Pemasukan bulanan baru',
    date: nowIso
  };
  operations.push({
    type: 'set',
    path: `${base}/transactions/${newTxId}`,
    data: wrapEncryptedDocument(uid, `${base}/transactions/${newTxId}`, newTxPayload, {
      extraFields: { type: 'income', dateIso: nowIso }
    })
  });

  // Recalculate dynamic budget amounts proportionally against new monthly income if income changed
  if (currentState.budgets?.categories?.length) {
    const budgetEngine = await getBudgetEngine();
    const scaledCats = currentState.budgets.categories.map((c) => ({
      ...c,
      amount: Math.round((amount * Number(c.percentage || 0)) / 100),
      budget: Math.round((amount * Number(c.percentage || 0)) / 100)
    }));
    const evalRes = budgetEngine.evaluateAllocation(amount, scaledCats);
    const nextBudgets = {
      monthlyIncome: amount,
      categories: evalRes.categories,
      totalAmount: evalRes.totalAmount,
      totalPercentage: evalRes.totalPercentage,
      remainingAmount: evalRes.remainingAmount,
      remainingPercentage: evalRes.remainingPercentage,
      lockedAmount: evalRes.lockedAmount,
      lockedPercentage: evalRes.lockedPercentage,
      updatedAt: nowIso
    };
    operations.push({
      type: 'set',
      path: `${base}/budgets/current`,
      data: wrapEncryptedDocument(uid, `${base}/budgets/current`, nextBudgets, {
        createdAt: currentState._docCreatedAt?.budgets || undefined
      })
    });
  }

  await firestore.commitBatch(uid, idToken, operations);
  const refreshed = await loadUserFinancialState(uid, idToken);
  await syncAiContext(uid, idToken, refreshed);
  return refreshed;
}

async function createGoal(uid, idToken, body) {
  const name = String(body.name || '').trim().slice(0, 100);
  const target = Math.round(Number(body.target));
  const saved = Math.max(0, Math.round(Number(body.saved || 0)));

  if (!name || !Number.isFinite(target) || target <= 0) {
    const err = new Error('Nama target dan nominal target (> 0) wajib diisi.');
    err.status = 400;
    throw err;
  }

  const goalId = makeDocId('goal');
  const goalPath = `users/${uid}/savings_goals/${goalId}`;
  const payload = {
    name,
    target,
    saved: Math.min(saved, target)
  };

  await firestore.setDocument(uid, idToken, goalPath, wrapEncryptedDocument(uid, goalPath, payload));
  const refreshed = await loadUserFinancialState(uid, idToken);
  await syncAiContext(uid, idToken, refreshed);
  return refreshed;
}

async function addGoalFund(uid, idToken, goalId, body) {
  const cleanId = String(goalId || '').trim();
  const addAmount = Math.round(Number(body.addAmount));
  if (!cleanId || !Number.isFinite(addAmount) || addAmount <= 0) {
    const err = new Error('Nominal tambahan dana target harus > 0.');
    err.status = 400;
    throw err;
  }

  const goalPath = `users/${uid}/savings_goals/${cleanId}`;
  const existingDoc = await firestore.getDocument(uid, idToken, goalPath);
  const existing = unwrapEncryptedDocument(uid, goalPath, existingDoc);
  if (!existing) {
    const err = new Error('Target tabungan tidak ditemukan.');
    err.status = 404;
    throw err;
  }

  const updatedPayload = {
    ...existing.payload,
    saved: Math.min((existing.payload.saved || 0) + addAmount, existing.payload.target)
  };

  await firestore.setDocument(
    uid,
    idToken,
    goalPath,
    wrapEncryptedDocument(uid, goalPath, updatedPayload, { createdAt: existing.createdAt })
  );

  const refreshed = await loadUserFinancialState(uid, idToken);
  await syncAiContext(uid, idToken, refreshed);
  return refreshed;
}

async function deleteGoal(uid, idToken, goalId) {
  const cleanId = String(goalId || '').trim();
  if (!cleanId) {
    const err = new Error('ID target tidak valid.');
    err.status = 400;
    throw err;
  }
  await firestore.deleteDocument(uid, idToken, `users/${uid}/savings_goals/${cleanId}`);
  const refreshed = await loadUserFinancialState(uid, idToken);
  await syncAiContext(uid, idToken, refreshed);
  return refreshed;
}

async function resetUserFinancialData(uid, idToken) {
  const currentState = await loadUserFinancialState(uid, idToken);
  const base = `users/${uid}`;
  const operations = [
    { type: 'delete', path: `${base}/onboarding/current` },
    { type: 'delete', path: `${base}/financial_profile/current` },
    { type: 'delete', path: `${base}/budgets/current` },
    { type: 'delete', path: `${base}/investments/current` },
    { type: 'delete', path: `${base}/emergency_fund/current` },
    { type: 'delete', path: `${base}/ai_context/current` }
  ];

  for (const tx of currentState.transactions) {
    operations.push({ type: 'delete', path: `${base}/transactions/${tx.id}` });
  }
  for (const goal of currentState.goals) {
    operations.push({ type: 'delete', path: `${base}/savings_goals/${goal.id}` });
  }

  await firestore.commitBatch(uid, idToken, operations);
  return loadUserFinancialState(uid, idToken);
}

async function appendAiConversation(uid, idToken, userMessage, aiReply) {
  const state = await loadUserFinancialState(uid, idToken);
  const base = `users/${uid}`;
  const aiPath = `${base}/ai_context/current`;
  const existingHistory = Array.isArray(state.aiContext?.conversationHistory)
    ? state.aiContext.conversationHistory
    : [];

  const nowIso = new Date().toISOString();
  const nextHistory = [
    ...existingHistory,
    { role: 'user', text: userMessage, timestamp: nowIso },
    { role: 'model', text: aiReply, timestamp: nowIso }
  ].slice(-20);

  const nextAiContext = {
    summary: state.summary,
    onboardingSnapshot: state.onboarding,
    budgetSnapshot: state.budgets,
    goalsSnapshot: state.goals,
    recentTransactions: (state.transactions || []).slice(0, 20),
    conversationHistory: nextHistory,
    syncedAt: nowIso
  };

  await firestore.setDocument(
    uid,
    idToken,
    aiPath,
    wrapEncryptedDocument(uid, aiPath, nextAiContext, {
      createdAt: state._docCreatedAt?.aiContext || undefined
    })
  );
  return nextHistory;
}

module.exports = {
  loadUserFinancialState,
  syncAiContext,
  saveOnboardingComplete,
  saveBudgets,
  createTransaction,
  updateTransaction,
  deleteTransaction,
  performMonthlyIncomeReset,
  createGoal,
  addGoalFund,
  deleteGoal,
  resetUserFinancialData,
  appendAiConversation,
  computeFinancialSummary
};
