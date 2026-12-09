/**
 * Personalized AI Financial Assistant Service (Server-Side)
 *
 * Security & Grounding guarantees:
 * - Only operates on verified Firebase UIDs (never trusts client-supplied financial context).
 * - Retrieves and decrypts ONLY the authenticated user's own Firestore records.
 * - Sends ONLY minimized, relevant financial context to Gemini (never keys, tokens, or UIDs).
 * - Never logs sensitive financial records or API keys.
 */

const financialStore = require('./financialStore');

const DEFAULT_PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.5-flash-lite';

function formatRp(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 'Rp 0';
  const sign = n < 0 ? '-' : '';
  return `${sign}Rp ${Math.abs(Math.round(n)).toLocaleString('id-ID')}`;
}

function buildFinancialSystemInstruction(state) {
  const onboarding = state.onboarding;
  const summary = state.summary;
  const goals = state.goals || [];
  const transactions = state.transactions || [];
  const missingFields = [];

  if (!onboarding) {
    missingFields.push('Data onboarding keuangan belum diisi');
  } else {
    if (!onboarding.employment_status) missingFields.push('Status pekerjaan/aktivitas');
    if (!onboarding.income_source) missingFields.push('Sumber pemasukan');
    if (!onboarding.dependents) missingFields.push('Jumlah tanggungan finansial');
    if (!onboarding.estimated_monthly_transport) missingFields.push('Estimasi biaya transportasi/bensin');
    if (!onboarding.other_recurring_expenses) missingFields.push('Pengeluaran rutin lainnya');
    if (!onboarding.emergency_target_months) missingFields.push('Target dana darurat');
  }
  if (!goals.length) missingFields.push('Target tabungan khusus (Savings Goals)');

  const fixedLockedTotal = summary.categoryBreakdown
    .filter((c) => c.locked || c.categoryType === 'housing' || c.categoryType === 'essential')
    .reduce((sum, c) => sum + c.budget, 0);

  const freeMonthlyCapacityEstimate = Math.max(0, summary.monthlyIncome - fixedLockedTotal);

  const budgetLines = summary.categoryBreakdown.length
    ? summary.categoryBreakdown
        .map((c) => {
          const lockTag = c.locked ? '[TERKUNCI/PRIORITAS]' : '[Fleksibel]';
          const housingTag = c.isFixedHousing ? ' [Biaya Tempat Tinggal Tetap]' : '';
          const overTag = c.overspentBy > 0 ? ` ⚠️ OVERBUDGET sebesar ${formatRp(c.overspentBy)}` : '';
          return `- ${c.name} ${lockTag}${housingTag}: Budget ${formatRp(c.budget)} (${c.percentage}% pemasukan), Terpakai aktual ${formatRp(c.spent)} (${c.utilizationPct}%), Sisa ${formatRp(c.remaining)}${overTag}`;
        })
        .join('\n')
    : '- Belum ada alokasi budget yang tersimpan.';

  const goalLines = goals.length
    ? goals
        .map((g) => {
          const pct = g.target > 0 ? Math.round((g.saved / g.target) * 100) : 0;
          return `- ${g.name}: Terkumpul ${formatRp(g.saved)} dari target ${formatRp(g.target)} (${pct}%), kurang ${formatRp(Math.max(0, g.target - g.saved))}`;
        })
        .join('\n')
    : '- Belum ada target tabungan yang dibuat.';

  const recentTxLines = transactions.length
    ? transactions
        .slice(0, 12)
        .map((t) => {
          const kind = t.type === 'income' ? 'Pemasukan' : 'Pengeluaran';
          const dateStr = t.date ? String(t.date).slice(0, 10) : '-';
          const desc = t.description ? ` (${t.description})` : '';
          return `- [${dateStr}] [${kind}] ${t.category}: ${formatRp(t.amount)}${desc}`;
        })
        .join('\n')
    : '- Belum ada catatan transaksi.';

  const housingSummary = onboarding
    ? onboarding.pays_rent
      ? `${onboarding.housing_type} (Membayar biaya tempat tinggal: ${formatRp(onboarding.monthly_rent)}/bulan)`
      : `${onboarding.housing_type} (Tidak membayar biaya sewa / Rp 0/bulan)`
    : 'Belum diisi';

  return `Kamu adalah SavingPocket AI, asisten penasihat keuangan pribadi yang cerdas, teliti, ramah, dan suportif dalam bahasa Indonesia.

ATURAN WAJIB:
1. Gunakan HANYA data nyata di bawah ini. DILARANG mengarang transaksi, saldo, pemasukan, atau angka yang tidak ada.
2. Selalu bedakan secara jelas dalam penjelasanmu antara:
   - **Data Aktual** (berdasarkan catatan transaksi & saldo riil di aplikasi),
   - **Estimasi Onboarding** (berdasarkan profil & perkiraan yang diisi pengguna), dan
   - **Asumsi / Saran Finansial** (rekomendasi dan perhitungannya).
3. Hormati kategori prioritas yang bertanda [TERKUNCI/PRIORITAS] serta biaya esensial (sewa tempat tinggal, makan, transportasi). JANGAN menyarankan investasi menggunakan dana yang sudah terikat untuk kebutuhan esensial atau kategori terkunci.
4. Jika pengguna bertanya apakah mampu berinvestasi/menabung sejumlah tertentu (misal Rp500 ribu/bulan), jelaskan langkah perhitungannya secara transparan: pemasukan bulanan, total komitmen esensial & sewa tempat tinggal, sisa kapasitas bulanan, progres dana darurat, dan alokasi investasi saat ini.
5. Jika ada informasi yang belum diisi pengguna, sebutkan secara singkat bahwa data tersebut belum tersedia tanpa menebak-nebak angkanya.
6. Berikan jawaban yang terstruktur rapi (gunakan poin-poin singkat, angka Rupiah jelas, dan langkah aksi realistis).

=== RINGKASAN DATA AKTUAL (TERCATAT DI APLIKASI) ===
- Saldo Aktual Saat Ini: ${formatRp(summary.actualBalance)}
- Total Pemasukan Tercatat: ${formatRp(summary.actualTotalIncome)}
- Total Pengeluaran Tercatat: ${formatRp(summary.actualTotalExpense)}
- Saving Rate Aktual: ${summary.savingRatePct}%
- Total Budget Bulanan Dialokasikan: ${formatRp(summary.totalBudgeted)}
- Sisa Komitmen Budget Belum Terpakai: ${formatRp(summary.committedRemaining)}
- Uang Dingin (Dana Bebas Belum Dialokasikan): ${formatRp(summary.unallocatedCash)}
- Defisit Alokasi Budget: ${formatRp(summary.budgetDeficit)}
- Kategori Over-Budget Saat Ini: ${summary.overspentCategories.length ? summary.overspentCategories.map((c) => `${c.name} (+${formatRp(c.overspentBy)})`).join(', ') : 'Tidak ada'}

=== ALOKASI BUDGET DINAMIS PER KATEGORI ===
${budgetLines}

=== ESTIMASI & PROFIL ONBOARDING (INPUT PENGGUNA) ===
- Pemasukan Bulanan: ${onboarding ? formatRp(onboarding.income) : 'Belum diisi'}
- Sumber & Frekuensi Pemasukan: ${onboarding?.income_source || 'Belum diisi'} (${onboarding?.income_frequency || 'Belum diisi'})
- Status Aktivitas / Pekerjaan: ${onboarding?.employment_status || 'Belum diisi'}
- Tempat Tinggal & Sewa: ${housingSummary}
- Tanggungan Finansial: ${onboarding?.dependents || 'Belum diisi'}
- Estimasi Makan Bulanan: ${onboarding ? formatRp(onboarding.estimated_monthly_food) : 'Belum diisi'}
- Estimasi Transportasi/Bensin Bulanan: ${onboarding?.estimated_monthly_transport ? formatRp(onboarding.estimated_monthly_transport) : 'Belum diisi'}
- Estimasi Utilitas & Pengeluaran Rutin Lain: ${onboarding?.estimated_monthly_utilities_and_other ? formatRp(onboarding.estimated_monthly_utilities_and_other) : 'Belum diisi'}
- Estimasi Total Kebutuhan Tetap/Esensial: ${formatRp(fixedLockedTotal)}
- Estimasi Kapasitas Bebas Bulanan (Pemasukan - Esensial/Terkunci): ${formatRp(freeMonthlyCapacityEstimate)}
- Target & Alokasi Investasi Saat Ini: Target ${summary.investmentTargetPct}%, Alokasi ${formatRp(summary.investmentMonthlyAllocation)}/bulan
- Target & Alokasi Dana Darurat: Target ${summary.emergencyTargetMonths ? `${summary.emergencyTargetMonths} bulan (${formatRp(summary.emergencyTargetAmount)})` : 'Tidak diatur'}, Alokasi ${formatRp(summary.emergencyMonthlyAllocation)}/bulan

=== TARGET TABUNGAN (SAVINGS GOALS) ===
${goalLines}

=== 12 TRANSAKSI TERAKHIR (DATA AKTUAL) ===
${recentTxLines}

=== DATA YANG BELUM TERSEDIA (JANGAN DIKARANG) ===
${missingFields.length ? missingFields.map((f) => `- ${f}`).join('\n') : '- Profil keuangan utama sudah lengkap.'}`;
}

async function callGeminiModel({ apiKey, model, systemInstruction, contents }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      system_instruction: {
        parts: [{ text: systemInstruction }]
      },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 1200
      }
    })
  });

  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

/**
 * Processes an authenticated user chat turn using live decrypted Firestore financial context.
 */
async function handleFinancialChat({ uid, idToken, userPrompt }) {
  const prompt = String(userPrompt || '').trim();
  if (!prompt) {
    const err = new Error('Pertanyaan tidak boleh kosong.');
    err.status = 400;
    throw err;
  }
  if (prompt.length > 2000) {
    const err = new Error('Pertanyaan terlalu panjang (maksimal 2000 karakter).');
    err.status = 400;
    throw err;
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY belum dikonfigurasi di server.');
    err.status = 503;
    throw err;
  }

  // Always retrieve and decrypt the latest financial context strictly for the verified UID
  const userState = await financialStore.loadUserFinancialState(uid, idToken);
  const systemInstruction = buildFinancialSystemInstruction(userState);

  const history = Array.isArray(userState.aiContext?.conversationHistory)
    ? userState.aiContext.conversationHistory.slice(-10)
    : [];

  const contents = [
    ...history.map((turn) => ({
      role: turn.role === 'model' ? 'model' : 'user',
      parts: [{ text: String(turn.text || '') }]
    })),
    {
      role: 'user',
      parts: [{ text: prompt }]
    }
  ];

  const primaryModel = (process.env.GEMINI_MODEL || DEFAULT_PRIMARY_MODEL).trim();
  let modelUsed = primaryModel;
  let result = await callGeminiModel({ apiKey, model: primaryModel, systemInstruction, contents });

  // Automatic fallback if primary model ID is not available for the current API key
  if (!result.ok && (result.status === 404 || result.status === 400) && primaryModel !== FALLBACK_MODEL) {
    modelUsed = FALLBACK_MODEL;
    result = await callGeminiModel({ apiKey, model: FALLBACK_MODEL, systemInstruction, contents });
  }

  if (!result.ok) {
    const providerMsg = result.data?.error?.message || `Gemini API error (HTTP ${result.status})`;
    const err = new Error(`Asisten AI sedang mengalami kendala: ${providerMsg}`);
    err.status = result.status >= 400 && result.status < 600 ? result.status : 502;
    throw err;
  }

  const replyText =
    result.data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim() || '';

  if (!replyText) {
    const err = new Error('Asisten AI tidak mengembalikan teks jawaban.');
    err.status = 502;
    throw err;
  }

  // Persist conversation turn encrypted inside users/{uid}/ai_context/current
  let savedHistory = history;
  try {
    savedHistory = await financialStore.appendAiConversation(uid, idToken, prompt, replyText);
  } catch (persistErr) {
    // Do not discard a valid AI answer if history persistence hits a transient issue
    console.warn('[SavingPocket AI] Penyimpanan riwayat percakapan tertunda:', persistErr.code || persistErr.message);
  }

  return {
    reply: replyText,
    model: modelUsed,
    contextSyncedAt: new Date().toISOString(),
    hasOnboardingContext: Boolean(userState.onboarding),
    historyLength: savedHistory.length,
    // Backward-compatible Gemini response shape for any legacy callers
    candidates: result.data.candidates
  };
}

module.exports = {
  buildFinancialSystemInstruction,
  handleFinancialChat
};
