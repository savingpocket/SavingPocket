/**
 * SavingPocket Conditional Onboarding Engine
 * Handles dynamic conditional questions (including housing & rental logic),
 * safe backward navigation, answer normalization, and structured schema output.
 */

export const HOUSING_OPTIONS = ['Kos', 'Rumah Orang Tua', 'Kontrak', 'Apartemen'];
export const RENT_ELIGIBLE_HOUSING = new Set(['Kos', 'Kontrak', 'Apartemen']);

export const ALL_ONBOARDING_STEPS = [
  {
    id: 'income',
    q: 'Berapa pemasukan bulanan kamu? <span style="color:var(--red)">*</span>',
    type: 'currency',
    key: 'income',
    required: true
  },
  {
    id: 'income_source_freq',
    q: 'Dari mana sumber & seberapa sering pemasukan kamu?',
    type: 'dual_select',
    key: 'incomeMeta',
    label1: 'Sumber Pemasukan',
    options1: ['Gaji Tetap', 'Uang Saku / Orang Tua', 'Freelance / Proyek', 'Bisnis / Usaha', 'Campuran'],
    label2: 'Frekuensi Pemasukan',
    options2: ['Bulanan', 'Mingguan', 'Dua Mingguan', 'Tidak Tetap'],
    required: false
  },
  {
    id: 'employment_status',
    q: 'Apa status aktivitas kamu saat ini?',
    type: 'options',
    key: 'employment_status',
    options: ['Pelajar / Mahasiswa', 'Karyawan Penuh Waktu', 'Freelancer / Paruh Waktu', 'Wirausaha', 'Lainnya'],
    required: false
  },
  {
    id: 'housing_type',
    q: 'Di mana kamu tinggal sekarang? <span style="color:var(--red)">*</span>',
    type: 'options',
    key: 'housing_type',
    options: HOUSING_OPTIONS,
    required: true
  },
  {
    id: 'pays_rent',
    q: 'Apakah kamu membayar biaya tempat tinggal? <span style="color:var(--red)">*</span>',
    type: 'options',
    key: 'pays_rent_choice',
    options: ['Ya', 'Tidak'],
    required: true,
    condition: (data) => RENT_ELIGIBLE_HOUSING.has(data.housing_type)
  },
  {
    id: 'monthly_rent',
    q: 'Berapa biaya tempat tinggal per bulan? <span style="color:var(--red)">*</span>',
    type: 'currency',
    key: 'monthly_rent',
    required: true,
    condition: (data) => RENT_ELIGIBLE_HOUSING.has(data.housing_type) && data.pays_rent === true
  },
  {
    id: 'dependents',
    q: 'Apakah kamu memiliki tanggungan finansial?',
    type: 'options',
    key: 'dependents',
    options: ['Tidak ada (0)', '1 orang', '2 orang', '3+ orang'],
    required: false
  },
  {
    id: 'mealCost',
    q: 'Sekali makan biasanya habis berapa? <span style="color:var(--red)">*</span>',
    type: 'currency',
    key: 'mealCost',
    required: true
  },
  {
    id: 'mealFreq',
    q: 'Dalam sehari makan berapa kali? <span style="color:var(--red)">*</span>',
    type: 'options',
    key: 'mealFreq',
    options: ['1 kali', '2 kali', '3 kali', '4 kali'],
    required: true
  },
  {
    id: 'fuelCost',
    q: 'Biasanya isi bensin / biaya transportasi sekali bayar berapa?',
    type: 'currency',
    key: 'fuelCost',
    required: false
  },
  {
    id: 'fuelDays',
    q: 'Biaya bensin / transportasi tersebut habis dalam berapa hari?',
    type: 'custom_numeric',
    key: 'fuelDays',
    required: false
  },
  {
    id: 'laundry',
    q: 'Berapa kali laundry dalam sebulan & harganya?',
    type: 'dual',
    key: 'laundry',
    label1: 'Kali sebulan',
    label2: 'Harga sekali (Rp)',
    required: false
  },
  {
    id: 'galon',
    q: 'Berapa kali beli galon dalam sebulan & harganya?',
    type: 'dual',
    key: 'galon',
    label1: 'Kali sebulan',
    label2: 'Harga satu galon (Rp)',
    required: false
  },
  {
    id: 'electricity',
    q: 'Berapa rata-rata listrik/token per bulan?',
    type: 'currency',
    key: 'electricity',
    required: false
  },
  {
    id: 'otherRecurring',
    q: 'Ada pengeluaran rutin lainnya per bulan? (Wi-Fi, langganan, cicilan)',
    type: 'currency',
    key: 'otherRecurring',
    required: false
  },
  {
    id: 'investPct',
    q: 'Target investasi bulanan?',
    type: 'options',
    key: 'investPct',
    options: ['0%', '5%', '10%', '20%', '30%'],
    required: false
  },
  {
    id: 'emergency',
    q: 'Target dana darurat?',
    type: 'options',
    key: 'emergency',
    options: ['Tidak', '3 bulan', '6 bulan', '12 bulan'],
    required: false
  }
];

/**
 * Returns the active ordered list of steps given the user's current answers.
 */
export function getActiveOnboardingSteps(data = {}) {
  return ALL_ONBOARDING_STEPS.filter((step) => {
    if (typeof step.condition !== 'function') return true;
    return Boolean(step.condition(data));
  });
}

/**
 * Normalizes dependent fields whenever an upstream answer changes (including on backward navigation).
 */
export function applyOnboardingAnswer(currentData = {}, stepKey, value) {
  const next = { ...currentData, [stepKey]: value };

  if (stepKey === 'housing_type') {
    next.living = value; // Backward-compatible alias
    if (!RENT_ELIGIBLE_HOUSING.has(value)) {
      next.pays_rent = false;
      next.pays_rent_choice = 'Tidak';
      next.monthly_rent = 0;
    }
  }

  if (stepKey === 'pays_rent_choice') {
    const pays = value === 'Ya';
    next.pays_rent = pays;
    if (!pays) {
      next.monthly_rent = 0;
    }
  }

  if (stepKey === 'monthly_rent') {
    const rent = Number(value);
    next.monthly_rent = Number.isFinite(rent) && rent > 0 ? Math.round(rent) : 0;
  }

  if (stepKey === 'incomeMeta' && value && typeof value === 'object') {
    next.income_source = value.source || null;
    next.income_frequency = value.frequency || null;
  }

  return next;
}

/**
 * Validates a single onboarding step answer.
 * Returns empty string if valid, or Indonesian error message if invalid.
 */
export function validateOnboardingStep(step, value) {
  if (!step) return '';
  if (step.id === 'monthly_rent') {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) {
      return 'Masukkan nominal biaya tempat tinggal bulanan yang valid (> Rp 0).';
    }
    if (num > 1_000_000_000) {
      return 'Nominal biaya tempat tinggal terlalu besar. Periksa kembali angka yang dimasukkan.';
    }
    return '';
  }

  if (step.required) {
    if (step.type === 'currency' && (!Number.isFinite(Number(value)) || Number(value) <= 0)) {
      return 'Wajib diisi dengan nilai valid (> Rp 0).';
    }
    if (step.type === 'options' && (value === null || value === undefined || value === '')) {
      return 'Pilih salah satu opsi wajib.';
    }
  }

  if (step.type === 'custom_numeric' && value !== null && value !== undefined && value !== '') {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0 || n > 365) {
      return 'Masukkan jumlah hari yang valid (1–365).';
    }
  }

  return '';
}

/**
 * Builds the canonical structured onboarding record ready for Firestore persistence & AI context.
 */
export function buildStructuredOnboardingRecord(rawData = {}) {
  const housing_type = HOUSING_OPTIONS.includes(rawData.housing_type)
    ? rawData.housing_type
    : (HOUSING_OPTIONS.includes(rawData.living) ? rawData.living : 'Rumah Orang Tua');

  const pays_rent = RENT_ELIGIBLE_HOUSING.has(housing_type) && Boolean(rawData.pays_rent);
  const monthly_rent = pays_rent && Number(rawData.monthly_rent) > 0
    ? Math.round(Number(rawData.monthly_rent))
    : 0;

  const mealFreqNum = parseInt(rawData.mealFreq, 10) || 2;
  const mealCostNum = Number(rawData.mealCost) > 0 ? Math.round(Number(rawData.mealCost)) : 0;
  const estimatedMonthlyFood = mealCostNum * mealFreqNum * 30;

  const fuelCostNum = Number(rawData.fuelCost) > 0 ? Math.round(Number(rawData.fuelCost)) : 0;
  const fuelDaysNum = Number(rawData.fuelDays) > 0 ? Math.round(Number(rawData.fuelDays)) : 0;
  const estimatedMonthlyTransport = fuelCostNum > 0 && fuelDaysNum > 0
    ? Math.round(fuelCostNum * (30 / fuelDaysNum))
    : 0;

  const laundryMonthly = Array.isArray(rawData.laundry) && Number(rawData.laundry[0]) > 0 && Number(rawData.laundry[1]) > 0
    ? Math.round(Number(rawData.laundry[0]) * Number(rawData.laundry[1]))
    : 0;
  const galonMonthly = Array.isArray(rawData.galon) && Number(rawData.galon[0]) > 0 && Number(rawData.galon[1]) > 0
    ? Math.round(Number(rawData.galon[0]) * Number(rawData.galon[1]))
    : 0;
  const electricityMonthly = Number(rawData.electricity) > 0 ? Math.round(Number(rawData.electricity)) : 0;
  const otherRecurringMonthly = Number(rawData.otherRecurring) > 0 ? Math.round(Number(rawData.otherRecurring)) : 0;

  const emergencyMonths = rawData.emergency && rawData.emergency !== 'Tidak'
    ? parseInt(rawData.emergency, 10) || 0
    : 0;

  return {
    income: Number(rawData.income) > 0 ? Math.round(Number(rawData.income)) : 0,
    income_source: rawData.income_source || rawData.incomeMeta?.source || null,
    income_frequency: rawData.income_frequency || rawData.incomeMeta?.frequency || 'Bulanan',
    employment_status: rawData.employment_status || null,
    housing_type,
    living: housing_type,
    pays_rent,
    monthly_rent,
    dependents: rawData.dependents || null,
    mealCost: mealCostNum,
    mealFreq: rawData.mealFreq || `${mealFreqNum} kali`,
    estimated_monthly_food: estimatedMonthlyFood,
    fuelCost: fuelCostNum,
    fuelDays: fuelDaysNum,
    estimated_monthly_transport: estimatedMonthlyTransport,
    laundry: Array.isArray(rawData.laundry) ? rawData.laundry : null,
    galon: Array.isArray(rawData.galon) ? rawData.galon : null,
    electricity: electricityMonthly,
    other_recurring_expenses: otherRecurringMonthly,
    estimated_monthly_utilities_and_other: laundryMonthly + galonMonthly + electricityMonthly + otherRecurringMonthly,
    investPct: rawData.investPct || null,
    invest_target_pct: parseInt(rawData.investPct, 10) || 0,
    emergency: rawData.emergency || 'Tidak',
    emergency_target_months: emergencyMonths,
    updated_at: new Date().toISOString()
  };
}
