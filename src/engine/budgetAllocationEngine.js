/**
 * SavingPocket Centralized Dynamic Budget Allocation Engine
 * Single source of truth used by Onboarding, Budget Manager, Quick Allocation, Dashboard, and Server Validation.
 */

export const HOUSING_RENT_KEYWORDS = [
  'kos',
  'kost',
  'kontrak',
  'kontrakan',
  'apartemen',
  'sewa',
  'tempat tinggal',
  'rent',
  'hunian'
];

export function roundPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100) / 100;
}

export function sanitizeAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

export function sanitizePercentage(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return roundPct(Math.min(100, Math.max(0, n)));
}

export function isHousingRentCategoryName(name) {
  const lower = String(name || '').toLowerCase().trim();
  return HOUSING_RENT_KEYWORDS.some((kw) => lower.includes(kw));
}

export function inferCategoryType(name, isFixedHousing = false) {
  if (isFixedHousing) return 'housing';
  const n = String(name || '').toLowerCase();
  if (isHousingRentCategoryName(n)) return 'housing';
  if (n.includes('darurat') || n.includes('emergency')) return 'emergency';
  if (n.includes('invest') || n.includes('saham') || n.includes('reksadana') || n.includes('emas')) return 'investment';
  if (n.includes('tabungan') || n.includes('saving') || n.includes('target')) return 'savings';
  if (
    n.includes('makan') ||
    n.includes('bensin') ||
    n.includes('transport') ||
    n.includes('listrik') ||
    n.includes('galon') ||
    n.includes('laundry') ||
    n.includes('tagihan') ||
    n.includes('cicilan')
  ) {
    return 'essential';
  }
  return 'lifestyle';
}

function makeCategoryId(name, idx = 0) {
  const slug = String(name || 'cat')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  return `cat_${slug || 'item'}_${idx}`;
}

/**
 * Normalizes a list of categories against monthlyIncome, ensuring synchronized
 * amount <-> percentage, valid non-negative bounds, lock status, and priorities.
 */
export function normalizeCategories(monthlyIncome, rawCategories = []) {
  const income = sanitizeAmount(monthlyIncome);
  const list = Array.isArray(rawCategories) ? rawCategories : [];

  return list.map((raw, idx) => {
    const name = String(raw?.name ?? '').trim();
    const isFixedHousing = Boolean(raw?.isFixedHousing);
    const locked = Boolean(raw?.locked);
    const priority = Number.isFinite(Number(raw?.priority)) && Number(raw.priority) > 0
      ? Math.round(Number(raw.priority))
      : idx + 1;

    let amount = sanitizeAmount(raw?.amount ?? raw?.budget ?? 0);
    let percentage = raw?.percentage !== undefined && raw?.percentage !== null
      ? roundPct(Math.max(0, Number(raw.percentage) || 0))
      : (income > 0 ? roundPct((amount / income) * 100) : 0);

    // Sync missing side from authoritative provided side
    if ((raw?.amount === undefined && raw?.budget === undefined) && raw?.percentage !== undefined && income > 0) {
      amount = Math.round((income * percentage) / 100);
    } else if (income > 0 && (raw?.amount !== undefined || raw?.budget !== undefined)) {
      percentage = roundPct((amount / income) * 100);
    }

    return {
      id: raw?.id || makeCategoryId(name, idx),
      name,
      amount,
      budget: amount, // Backward-compatible alias used across existing UI
      percentage,
      locked,
      priority,
      isFixedHousing,
      categoryType: raw?.categoryType || inferCategoryType(name, isFixedHousing)
    };
  });
}

/**
 * Evaluates full real-time allocation metrics without mutating input categories.
 */
export function evaluateAllocation(monthlyIncome, rawCategories = []) {
  const income = sanitizeAmount(monthlyIncome);
  const categories = normalizeCategories(income, rawCategories);

  let totalAmount = 0;
  let totalPercentage = 0;
  let lockedAmount = 0;
  let lockedPercentage = 0;
  let adjustableAmount = 0;
  let adjustablePercentage = 0;
  let lockedCount = 0;
  let adjustableCount = 0;

  for (const cat of categories) {
    totalAmount += cat.amount;
    totalPercentage += cat.percentage;
    if (cat.locked) {
      lockedAmount += cat.amount;
      lockedPercentage += cat.percentage;
      lockedCount += 1;
    } else {
      adjustableAmount += cat.amount;
      adjustablePercentage += cat.percentage;
      adjustableCount += 1;
    }
  }

  totalPercentage = roundPct(totalPercentage);
  lockedPercentage = roundPct(lockedPercentage);
  adjustablePercentage = roundPct(adjustablePercentage);

  const excessAmount = income > 0 ? Math.max(0, totalAmount - income) : 0;
  const excessPercentage = roundPct(Math.max(0, totalPercentage - 100));
  const remainingAmount = income > 0 ? Math.max(0, income - totalAmount) : 0;
  const remainingPercentage = roundPct(Math.max(0, 100 - totalPercentage));

  const availableForAdjustableAmount = income > 0 ? Math.max(0, income - lockedAmount) : 0;
  const availableForAdjustablePct = roundPct(Math.max(0, 100 - lockedPercentage));

  const isOverAllocated = (income > 0 && totalAmount > income) || totalPercentage > 100.01;
  const lockedExceedsIncome = (income > 0 && lockedAmount > income) || lockedPercentage > 100.01;

  let warningMessage = '';
  if (lockedExceedsIncome) {
    warningMessage = `Kategori terkunci mencapai ${lockedPercentage}% (melebihi 100% pemasukan). Buka kunci atau kurangi salah satu kategori prioritas.`;
  } else if (isOverAllocated) {
    warningMessage = `Total alokasi ${totalPercentage}% melebihi 100% pemasukan (kelebihan ${excessPercentage}% / Rp ${excessAmount.toLocaleString('id-ID')}). Sisa kapasitas untuk kategori fleksibel adalah ${availableForAdjustablePct}% (Rp ${availableForAdjustableAmount.toLocaleString('id-ID')}).`;
  }

  return {
    income,
    categories,
    totalAmount,
    totalPercentage,
    lockedAmount,
    lockedPercentage,
    lockedCount,
    adjustableAmount,
    adjustablePercentage,
    adjustableCount,
    remainingAmount,
    remainingPercentage,
    excessAmount,
    excessPercentage,
    availableForAdjustableAmount,
    availableForAdjustablePct,
    isOverAllocated,
    lockedExceedsIncome,
    canAutoRebalance: isOverAllocated && !lockedExceedsIncome && adjustableCount > 0,
    warningMessage
  };
}

/**
 * Updates a category by percentage and recalculates nominal amount immediately.
 * Never silently alters locked or other categories unless user explicitly invokes rebalance.
 */
export function updateCategoryPercentage(monthlyIncome, rawCategories, indexOrId, nextPercentage) {
  const income = sanitizeAmount(monthlyIncome);
  const categories = normalizeCategories(income, rawCategories);
  const targetIdx = typeof indexOrId === 'number'
    ? indexOrId
    : categories.findIndex((c) => c.id === indexOrId);

  if (targetIdx < 0 || !categories[targetIdx]) {
    return evaluateAllocation(income, categories);
  }

  const pct = sanitizePercentage(nextPercentage);
  const amount = income > 0 ? Math.round((income * pct) / 100) : 0;

  categories[targetIdx] = {
    ...categories[targetIdx],
    percentage: pct,
    amount,
    budget: amount
  };

  return evaluateAllocation(income, categories);
}

/**
 * Updates a category by nominal Rupiah amount and recalculates percentage immediately.
 */
export function updateCategoryAmount(monthlyIncome, rawCategories, indexOrId, nextAmount) {
  const income = sanitizeAmount(monthlyIncome);
  const categories = normalizeCategories(income, rawCategories);
  const targetIdx = typeof indexOrId === 'number'
    ? indexOrId
    : categories.findIndex((c) => c.id === indexOrId);

  if (targetIdx < 0 || !categories[targetIdx]) {
    return evaluateAllocation(income, categories);
  }

  const amount = sanitizeAmount(nextAmount);
  const percentage = income > 0 ? roundPct((amount / income) * 100) : 0;

  categories[targetIdx] = {
    ...categories[targetIdx],
    amount,
    budget: amount,
    percentage
  };

  return evaluateAllocation(income, categories);
}

/**
 * Toggles lock status on a category.
 */
export function toggleCategoryLock(monthlyIncome, rawCategories, indexOrId) {
  const income = sanitizeAmount(monthlyIncome);
  const categories = normalizeCategories(income, rawCategories);
  const targetIdx = typeof indexOrId === 'number'
    ? indexOrId
    : categories.findIndex((c) => c.id === indexOrId);

  if (targetIdx >= 0 && categories[targetIdx]) {
    categories[targetIdx] = {
      ...categories[targetIdx],
      locked: !categories[targetIdx].locked
    };
  }
  return evaluateAllocation(income, categories);
}

/**
 * Rebalances ONLY adjustable (unlocked) categories to fit within remaining capacity (100% - locked%).
 * - Never mutates locked categories.
 * - strategy 'proportional': scales all adjustable categories fairly by their relative weight
 *   (e.g., Food locked 80% -> remaining 20%; Investment 30% + Emergency 10% = 40% -> 15% + 5%).
 * - strategy 'priority': allocates remaining capacity strictly by ascending `priority` order.
 * Returns detailed per-category adjustments and human-readable Indonesian explanation.
 */
export function rebalanceAdjustableCategories(monthlyIncome, rawCategories, strategy = 'proportional') {
  const income = sanitizeAmount(monthlyIncome);
  const before = evaluateAllocation(income, rawCategories);

  if (!before.isOverAllocated) {
    return {
      ...before,
      adjusted: false,
      adjustments: [],
      explanation: 'Alokasi sudah berada dalam batas 100% pemasukan. Tidak ada penyesuaian yang diperlukan.'
    };
  }

  if (before.lockedExceedsIncome) {
    return {
      ...before,
      adjusted: false,
      adjustments: [],
      explanation: `Tidak dapat menyesuaikan otomatis karena kategori terkunci saja sudah ${before.lockedPercentage}% (> 100%). Buka kunci atau turunkan kategori terkunci terlebih dahulu.`
    };
  }

  const adjustableIndices = before.categories
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => !c.locked);

  if (!adjustableIndices.length) {
    return {
      ...before,
      adjusted: false,
      adjustments: [],
      explanation: 'Semua kategori dalam status terkunci. Buka kunci minimal satu kategori agar bisa disesuaikan.'
    };
  }

  const remainingAmt = Math.max(0, income - before.lockedAmount);
  const nextCategories = before.categories.map((c) => ({ ...c }));
  const adjustments = [];

  if (strategy === 'priority') {
    const sorted = [...adjustableIndices].sort((a, b) => a.c.priority - b.c.priority || a.i - b.i);
    let pool = remainingAmt;

    for (const { c, i } of sorted) {
      const assignedAmt = Math.min(c.amount, pool);
      pool = Math.max(0, pool - assignedAmt);
      const assignedPct = income > 0 ? roundPct((assignedAmt / income) * 100) : 0;

      if (assignedAmt !== c.amount) {
        adjustments.push({
          id: c.id,
          name: c.name,
          beforeAmount: c.amount,
          afterAmount: assignedAmt,
          beforePct: c.percentage,
          afterPct: assignedPct
        });
      }

      nextCategories[i] = {
        ...c,
        amount: assignedAmt,
        budget: assignedAmt,
        percentage: assignedPct
      };
    }
  } else {
    // Fair proportional distribution across adjustable categories (no arbitrary bias)
    const adjustableTotalAmt = adjustableIndices.reduce((sum, { c }) => sum + c.amount, 0);

    if (adjustableTotalAmt <= 0 || remainingAmt <= 0) {
      for (const { c, i } of adjustableIndices) {
        if (c.amount !== 0) {
          adjustments.push({
            id: c.id,
            name: c.name,
            beforeAmount: c.amount,
            afterAmount: 0,
            beforePct: c.percentage,
            afterPct: 0
          });
        }
        nextCategories[i] = { ...c, amount: 0, budget: 0, percentage: 0 };
      }
    } else {
      const scale = remainingAmt / adjustableTotalAmt;
      let distributed = 0;

      const provisional = adjustableIndices.map(({ c, i }) => {
        const exact = c.amount * scale;
        const floored = Math.floor(exact);
        distributed += floored;
        return { c, i, floored, frac: exact - floored };
      });

      // Distribute rounding remainder fairly by largest fractional part
      let remainder = remainingAmt - distributed;
      const byFrac = [...provisional].sort((a, b) => b.frac - a.frac);
      for (let k = 0; k < byFrac.length && remainder > 0; k++) {
        byFrac[k].floored += 1;
        remainder -= 1;
      }

      for (const item of provisional) {
        const assignedAmt = item.floored;
        const assignedPct = income > 0 ? roundPct((assignedAmt / income) * 100) : 0;
        if (assignedAmt !== item.c.amount) {
          adjustments.push({
            id: item.c.id,
            name: item.c.name,
            beforeAmount: item.c.amount,
            afterAmount: assignedAmt,
            beforePct: item.c.percentage,
            afterPct: assignedPct
          });
        }
        nextCategories[item.i] = {
          ...item.c,
          amount: assignedAmt,
          budget: assignedAmt,
          percentage: assignedPct
        };
      }
    }
  }

  const after = evaluateAllocation(income, nextCategories);
  const strategyLabel = strategy === 'priority' ? 'berdasarkan urutan prioritas' : 'secara proporsional';
  const details = adjustments
    .map((a) => `${a.name}: ${a.beforePct}% → ${a.afterPct}% (Rp ${a.afterAmount.toLocaleString('id-ID')})`)
    .join('; ');

  const explanation = adjustments.length
    ? `Kategori fleksibel disesuaikan ${strategyLabel} agar muat dalam sisa kapasitas ${before.availableForAdjustablePct}% (kategori terkunci tidak diubah). Perubahan: ${details}.`
    : 'Tidak ada kategori fleksibel yang perlu diubah.';

  return {
    ...after,
    adjusted: adjustments.length > 0,
    adjustments,
    explanation
  };
}

/**
 * Adds, updates, or removes the fixed monthly housing expense without double-counting.
 */
export function applyHousingExpenseCategory(monthlyIncome, rawCategories, housingData = {}) {
  const income = sanitizeAmount(monthlyIncome);
  const categories = normalizeCategories(income, rawCategories);
  const housingType = housingData.housing_type || housingData.living || 'Rumah Orang Tua';
  const paysRent = housingType !== 'Rumah Orang Tua' && Boolean(housingData.pays_rent);
  const monthlyRent = paysRent ? sanitizeAmount(housingData.monthly_rent) : 0;

  if (!paysRent || monthlyRent <= 0) {
    // Remove auto-generated fixed housing category when user no longer pays rent
    const filtered = categories.filter((c) => !c.isFixedHousing);
    return evaluateAllocation(income, filtered);
  }

  const rentLabel = `Biaya ${housingType}`;
  // Anti-double-counting: check if user already has a rent/housing category
  const existingIdx = categories.findIndex((c) => c.isFixedHousing || isHousingRentCategoryName(c.name));

  if (existingIdx >= 0) {
    categories[existingIdx] = {
      ...categories[existingIdx],
      name: categories[existingIdx].isFixedHousing ? rentLabel : categories[existingIdx].name,
      amount: monthlyRent,
      budget: monthlyRent,
      percentage: income > 0 ? roundPct((monthlyRent / income) * 100) : 0,
      locked: true,
      priority: 1,
      isFixedHousing: true,
      categoryType: 'housing'
    };
  } else {
    categories.unshift({
      id: 'cat_housing_rent',
      name: rentLabel,
      amount: monthlyRent,
      budget: monthlyRent,
      percentage: income > 0 ? roundPct((monthlyRent / income) * 100) : 0,
      locked: true,
      priority: 1,
      isFixedHousing: true,
      categoryType: 'housing'
    });
  }

  return evaluateAllocation(income, categories);
}

/**
 * Builds the initial dynamic budget breakdown from structured onboarding answers.
 */
export function buildInitialDynamicBudget(rawData = {}) {
  const income = sanitizeAmount(rawData.income);
  const housingType = rawData.housing_type || rawData.living || 'Rumah Orang Tua';
  const paysRent = housingType !== 'Rumah Orang Tua' && Boolean(rawData.pays_rent);
  const monthlyRent = paysRent ? sanitizeAmount(rawData.monthly_rent) : 0;

  const categories = [];
  let priority = 1;

  if (paysRent && monthlyRent > 0) {
    categories.push({
      id: 'cat_housing_rent',
      name: `Biaya ${housingType}`,
      amount: monthlyRent,
      locked: true,
      priority: priority++,
      isFixedHousing: true,
      categoryType: 'housing'
    });
  }

  const mealFreq = parseInt(rawData.mealFreq, 10) || 2;
  const mealCost = sanitizeAmount(rawData.mealCost);
  const mealBudget = mealCost * mealFreq * 30;
  categories.push({
    id: 'cat_makan',
    name: 'Makan',
    amount: mealBudget,
    locked: true,
    priority: priority++,
    isFixedHousing: false,
    categoryType: 'essential'
  });

  if (sanitizeAmount(rawData.fuelCost) > 0 && Number(rawData.fuelDays) > 0) {
    categories.push({
      id: 'cat_bensin',
      name: 'Bensin & Transportasi',
      amount: Math.round(sanitizeAmount(rawData.fuelCost) * (30 / Number(rawData.fuelDays))),
      locked: false,
      priority: priority++,
      isFixedHousing: false,
      categoryType: 'essential'
    });
  }

  if (Array.isArray(rawData.laundry) && Number(rawData.laundry[0]) > 0 && sanitizeAmount(rawData.laundry[1]) > 0) {
    categories.push({
      id: 'cat_laundry',
      name: 'Laundry',
      amount: Math.round(Number(rawData.laundry[0]) * sanitizeAmount(rawData.laundry[1])),
      locked: false,
      priority: priority++,
      isFixedHousing: false,
      categoryType: 'essential'
    });
  }

  if (Array.isArray(rawData.galon) && Number(rawData.galon[0]) > 0 && sanitizeAmount(rawData.galon[1]) > 0) {
    categories.push({
      id: 'cat_galon',
      name: 'Galon',
      amount: Math.round(Number(rawData.galon[0]) * sanitizeAmount(rawData.galon[1])),
      locked: false,
      priority: priority++,
      isFixedHousing: false,
      categoryType: 'essential'
    });
  }

  if (sanitizeAmount(rawData.electricity) > 0) {
    categories.push({
      id: 'cat_listrik',
      name: 'Listrik',
      amount: sanitizeAmount(rawData.electricity),
      locked: false,
      priority: priority++,
      isFixedHousing: false,
      categoryType: 'essential'
    });
  }

  if (sanitizeAmount(rawData.otherRecurring) > 0) {
    categories.push({
      id: 'cat_rutin_lainnya',
      name: 'Pengeluaran Rutin Lainnya',
      amount: sanitizeAmount(rawData.otherRecurring),
      locked: false,
      priority: priority++,
      isFixedHousing: false,
      categoryType: 'essential'
    });
  }

  // Equal adjustable priority for Investment & Emergency Fund (never arbitrarily favor one)
  const savingsPriority = priority++;
  const investPctNum = parseInt(rawData.investPct, 10) || 0;
  if (investPctNum > 0 && income > 0) {
    categories.push({
      id: 'cat_investasi',
      name: 'Investasi',
      amount: Math.round((income * investPctNum) / 100),
      percentage: investPctNum,
      locked: false,
      priority: savingsPriority,
      isFixedHousing: false,
      categoryType: 'investment'
    });
  }

  if (rawData.emergency && rawData.emergency !== 'Tidak' && income > 0) {
    categories.push({
      id: 'cat_dana_darurat',
      name: 'Dana Darurat',
      amount: Math.round(income * 0.1),
      percentage: 10,
      locked: false,
      priority: savingsPriority,
      isFixedHousing: false,
      categoryType: 'emergency'
    });
  }

  return evaluateAllocation(income, categories);
}

/**
 * Validates that a budget state is safe to persist (total <= 100%, unique names, non-negative).
 */
export function validateBudgetForSave(monthlyIncome, rawCategories = []) {
  const evaluation = evaluateAllocation(monthlyIncome, rawCategories);
  const errors = [];

  if (!evaluation.categories.length) {
    errors.push('Minimal harus ada 1 kategori budget.');
  }

  const seen = new Set();
  for (const cat of evaluation.categories) {
    if (!cat.name) {
      errors.push('Nama kategori tidak boleh kosong.');
      break;
    }
    const lower = cat.name.toLowerCase();
    if (seen.has(lower)) {
      errors.push(`Nama kategori "${cat.name}" duplikat. Gunakan nama unik.`);
      break;
    }
    seen.add(lower);

    if (cat.amount < 0 || cat.percentage < 0) {
      errors.push(`Kategori "${cat.name}" tidak boleh bernilai negatif.`);
    }
  }

  if (evaluation.isOverAllocated) {
    errors.push(evaluation.warningMessage);
  }

  return {
    valid: errors.length === 0,
    errors,
    evaluation
  };
}
