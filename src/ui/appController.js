/**
 * SavingPocket Main Application Controller (ES Module)
 *
 * Connects:
 * - Firebase Auth lifecycle (spOnAuthenticated / spOnSignedOut)
 * - Encrypted Firestore Backend API (financeApiService)
 * - Centralized Dynamic Budget Allocation Engine (budgetAllocationEngine)
 * - Conditional Housing Onboarding Engine (onboardingEngine)
 * - Personalized AI Financial Assistant
 */

import {
  normalizeCategories,
  evaluateAllocation,
  updateCategoryPercentage,
  updateCategoryAmount,
  toggleCategoryLock,
  rebalanceAdjustableCategories,
  buildInitialDynamicBudget,
  validateBudgetForSave
} from '../engine/budgetAllocationEngine.js';

import {
  getActiveOnboardingSteps,
  applyOnboardingAnswer,
  validateOnboardingStep,
  buildStructuredOnboardingRecord
} from '../engine/onboardingEngine.js';

import {
  fetchFinancialBootstrap,
  persistOnboarding,
  persistBudgets,
  persistNewTransaction,
  persistUpdatedTransaction,
  persistDeleteTransaction,
  persistMonthlyIncomeReset,
  persistNewGoal,
  persistAddGoalFund,
  persistDeleteGoal,
  persistResetFinancialData,
  sendPersonalizedAiChat
} from '../services/financeApiService.js';

/* =======================================================
   NON-SENSITIVE UI PREFS & IN-MEMORY USER-ISOLATED STATE
   ======================================================= */
const THEME_STORAGE_KEY = 'sp_theme';

// Clear any legacy unencrypted financial keys from localStorage
function purgeLegacyLocalStorage() {
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith('sp_') && k !== THEME_STORAGE_KEY)
      .forEach((k) => localStorage.removeItem(k));
  } catch (_) {}
}
purgeLegacyLocalStorage();

function getSavedTheme() {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) return 'light';
    return raw.replace(/"/g, '') === 'dark' ? 'dark' : 'light';
  } catch (_) {
    return 'light';
  }
}

function createEmptyState() {
  return {
    uid: null,
    onboarding: null, // { income, categories, raw }
    budgets: null,
    financialProfile: null,
    investments: null,
    emergencyFund: null,
    transactions: [],
    goals: [],
    aiHistory: [],
    aiSyncedAt: null,
    encryption: null,
    theme: getSavedTheme(),
    incomeCategories: ['Gaji', 'Jajan'],
    expenseCategories: ['Makan', 'Bensin & Transportasi', 'Investasi', 'Dana Darurat'],
    userProfile: { name: 'Pengguna SavingPocket', email: '-', phone: '-', avatar: '' }
  };
}

let state = createEmptyState();

function fmt(n) {
  const num = Number(n) || 0;
  const sign = num < 0 ? '-' : '';
  return `${sign}Rp ${Math.abs(Math.round(num)).toLocaleString('id-ID')}`;
}

function parseRp(s) {
  return parseInt(String(s || '').replace(/\D/g, '') || '0', 10);
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

function sanitizeRenderedHtml(html) {
  const template = document.createElement('template');
  template.innerHTML = String(html || '');
  const forbiddenTags = ['script', 'iframe', 'object', 'embed', 'style', 'link', 'meta', 'form'];
  forbiddenTags.forEach((tag) => {
    template.content.querySelectorAll(tag).forEach((el) => el.remove());
  });
  template.content.querySelectorAll('*').forEach((el) => {
    Array.from(el.attributes).forEach((attr) => {
      const name = attr.name.toLowerCase();
      const val = String(attr.value || '').trim().toLowerCase();
      if (name.startsWith('on') || ((name === 'href' || name === 'src') && val.startsWith('javascript:'))) {
        el.removeAttribute(attr.name);
      }
    });
  });
  return template.innerHTML;
}

function hydrateStateFromServer(serverData, firebaseUser = null) {
  if (firebaseUser) {
    state.uid = firebaseUser.uid;
    state.userProfile = {
      name: firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'Pengguna SavingPocket',
      email: firebaseUser.email || '-',
      phone: firebaseUser.phoneNumber || '-',
      avatar: firebaseUser.photoURL || ''
    };
  }

  if (!serverData) return;

  const monthlyIncome = Number(
    serverData.budgets?.monthlyIncome ||
    serverData.onboarding?.income ||
    serverData.financialProfile?.monthlyIncome ||
    0
  );

  const normalizedCategories = serverData.budgets?.categories
    ? normalizeCategories(monthlyIncome, serverData.budgets.categories)
    : [];

  state.onboarding = serverData.onboarding
    ? {
        income: monthlyIncome,
        categories: normalizedCategories,
        raw: serverData.onboarding
      }
    : null;

  state.budgets = serverData.budgets || null;
  state.financialProfile = serverData.financialProfile || null;
  state.investments = serverData.investments || null;
  state.emergencyFund = serverData.emergencyFund || null;
  state.transactions = Array.isArray(serverData.transactions) ? serverData.transactions : [];
  state.goals = Array.isArray(serverData.goals) ? serverData.goals : [];
  state.aiHistory = Array.isArray(serverData.aiContext?.conversationHistory)
    ? serverData.aiContext.conversationHistory
    : [];
  state.aiSyncedAt = serverData.aiContext?.syncedAt || null;
  state.encryption = serverData.encryption || null;

  if (Array.isArray(serverData.financialProfile?.incomeCategories) && serverData.financialProfile.incomeCategories.length) {
    state.incomeCategories = serverData.financialProfile.incomeCategories;
  }
  if (Array.isArray(serverData.financialProfile?.expenseCategories) && serverData.financialProfile.expenseCategories.length) {
    state.expenseCategories = serverData.financialProfile.expenseCategories;
  } else if (normalizedCategories.length) {
    state.expenseCategories = [...new Set(normalizedCategories.map((c) => c.name))];
  }
}

/* =======================================================
   GLASSMORPHIC MODAL CONTROLLER (SPRING + SCROLL LOCK)
   ======================================================= */
function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('hidden', 'is-closing');
  document.body.classList.add('modal-open');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (!el || el.classList.contains('hidden')) return;
  el.classList.add('is-closing');
  setTimeout(() => {
    el.classList.add('hidden');
    el.classList.remove('is-closing');
    const anyOpen = document.querySelector('.modal-overlay:not(.hidden)');
    if (!anyOpen) document.body.classList.remove('modal-open');
  }, 190);
}

document.querySelectorAll('.modal-overlay').forEach((overlay) => {
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && overlay.dataset.dismissible === 'true') {
      closeModal(overlay.id);
    }
  });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const openDismissible = Array.from(document.querySelectorAll('.modal-overlay:not(.hidden)'))
      .reverse()
      .find((m) => m.dataset.dismissible === 'true');
    if (openDismissible) closeModal(openDismissible.id);
  }
});

/* =======================================================
   FLOATING CAPSULE SLIDING INDICATOR ENGINE
   ======================================================= */
let currentNavIndex = 0;
let navSyncTimer = null;

function positionNavIndicator(activeBtn) {
  const indicator = document.getElementById('navIndicator');
  const nav = document.getElementById('floatingNav');
  if (!indicator || !activeBtn || !nav) return;

  const isDesktopVertical = typeof window.matchMedia === 'function'
    && window.matchMedia('(min-width: 1024px)').matches;

  indicator.classList.toggle('is-ai', activeBtn.classList.contains('nav-item-ai'));

  if (isDesktopVertical) {
    const width = activeBtn.offsetWidth;
    const height = activeBtn.offsetHeight;
    const offsetLeft = activeBtn.offsetLeft;
    const offsetTop = activeBtn.offsetTop;
    if (!width || !height) return;

    indicator.style.width = width + 'px';
    indicator.style.height = height + 'px';
    indicator.style.transform = `translate3d(${offsetLeft}px, ${offsetTop}px, 0)`;
  } else {
    const width = activeBtn.offsetWidth;
    const offsetLeft = activeBtn.offsetLeft;
    if (!width) return;

    indicator.style.height = '';
    indicator.style.width = width + 'px';
    indicator.style.transform = `translate3d(${offsetLeft}px, 0, 0)`;
  }
}

function updateNavIndicator(activeBtn) {
  if (!activeBtn) return;
  positionNavIndicator(activeBtn);
  requestAnimationFrame(() => positionNavIndicator(activeBtn));

  clearTimeout(navSyncTimer);
  navSyncTimer = setTimeout(() => {
    const currentActive = document.querySelector('.nav-item.active');
    if (currentActive) positionNavIndicator(currentActive);
  }, 340);
}

const floatingNavEl = document.getElementById('floatingNav');
const mainAppEl = document.getElementById('mainApp');
if (floatingNavEl) {
  floatingNavEl.addEventListener('mouseenter', () => {
    if (mainAppEl) mainAppEl.classList.add('nav-hovered');
    const activeBtn = document.querySelector('.nav-item.active');
    if (activeBtn) updateNavIndicator(activeBtn);
  });
  floatingNavEl.addEventListener('mouseleave', () => {
    if (mainAppEl) mainAppEl.classList.remove('nav-hovered');
    const activeBtn = document.querySelector('.nav-item.active');
    if (activeBtn) updateNavIndicator(activeBtn);
  });
  floatingNavEl.addEventListener('transitionend', (e) => {
    if (e.propertyName === 'width') {
      const activeBtn = document.querySelector('.nav-item.active');
      if (activeBtn) positionNavIndicator(activeBtn);
      if (state.onboarding && document.getElementById('pageDashboard').classList.contains('active')) {
        drawPieChart();
      }
    }
  });
}

if (typeof ResizeObserver !== 'undefined' && floatingNavEl) {
  const navResizeObs = new ResizeObserver(() => {
    const activeBtn = document.querySelector('.nav-item.active');
    if (activeBtn) positionNavIndicator(activeBtn);
  });
  navResizeObs.observe(floatingNavEl);
  floatingNavEl.querySelectorAll('.nav-item').forEach((btn) => navResizeObs.observe(btn));
}

let resizeRedrawTimer = null;
window.addEventListener('resize', () => {
  const activeBtn = document.querySelector('.nav-item.active');
  if (activeBtn) positionNavIndicator(activeBtn);
  clearTimeout(resizeRedrawTimer);
  resizeRedrawTimer = setTimeout(() => {
    if (state.onboarding && document.getElementById('pageDashboard').classList.contains('active')) {
      drawPieChart();
    }
  }, 120);
});

/* =======================================================
   SCROLL REVEAL & SKELETON
   ======================================================= */
const revealObserver = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    if (entry.isIntersecting) entry.target.classList.add('is-visible');
  });
}, { threshold: 0.08 });

function observeReveals() {
  document.querySelectorAll('.reveal-item').forEach((el) => revealObserver.observe(el));
}

function applySkeleton(loading = true) {
  const ids = [
    'dashBalance', 'dashUnallocated', 'dashJajanAman', 'dashIncome',
    'dashExpense', 'dashSavingRate', 'budgetCatsContainer', 'goalsContainer', 'txListContainer'
  ];
  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('skeleton', loading);
  });
}

/* =======================================================
   CENTRALIZED DYNAMIC BUDGET ALLOCATION EDITOR COMPONENT
   ======================================================= */
const editorExpandedIndexMap = new WeakMap();

function getCategoryIconName(cat) {
  const name = String(cat?.name || '').toLowerCase();
  const type = String(cat?.categoryType || '').toLowerCase();
  if (cat?.isFixedHousing || type === 'housing' || name.includes('kos') || name.includes('kontrak') || name.includes('apartemen') || name.includes('sewa')) {
    return 'home';
  }
  if (name.includes('makan') || name.includes('jajan') || name.includes('kopi') || name.includes('minum')) {
    return 'utensils';
  }
  if (name.includes('bensin') || name.includes('transport') || name.includes('ojek') || name.includes('parkir')) {
    return 'car';
  }
  if (type === 'investment' || name.includes('invest') || name.includes('saham') || name.includes('reksa') || name.includes('emas')) {
    return 'trending-up';
  }
  if (type === 'emergency' || name.includes('darurat')) {
    return 'shield-check';
  }
  if (name.includes('listrik') || name.includes('wifi') || name.includes('internet') || name.includes('pulsa')) {
    return 'zap';
  }
  if (name.includes('galon') || name.includes('air')) {
    return 'droplet';
  }
  if (name.includes('laundry') || name.includes('cuci') || name.includes('baju')) {
    return 'shirt';
  }
  if (type === 'savings' || name.includes('tabung') || name.includes('target')) {
    return 'piggy-bank';
  }
  return 'wallet';
}

function setEditorExpandedIndex(listContainerEl, idx) {
  if (!listContainerEl) return;
  editorExpandedIndexMap.set(listContainerEl, idx);
}

function renderDynamicBudgetEditor({
  income,
  categories,
  summaryContainerEl,
  listContainerEl,
  explanation = '',
  onChange
}) {
  const evalRes = evaluateAllocation(income, categories);
  const working = evalRes.categories.map((c) => ({ ...c }));

  let expandedIdx = editorExpandedIndexMap.has(listContainerEl)
    ? editorExpandedIndexMap.get(listContainerEl)
    : null;
  if (expandedIdx !== null && (expandedIdx < 0 || expandedIdx >= working.length)) {
    expandedIdx = null;
    editorExpandedIndexMap.set(listContainerEl, null);
  }

  // Render simplified 2-column summary, clean progress bar, concise warning & secondary composition
  if (summaryContainerEl) {
    const isOver = evalRes.isOverAllocated;
    const isBalanced = !isOver && evalRes.income > 0 && evalRes.remainingAmount === 0;
    const rawPct = evalRes.income > 0 ? (evalRes.totalAmount / evalRes.income) * 100 : 0;

    let progressBarHtml = '';
    if (isOver && evalRes.totalAmount > 0) {
      const baseRatio = Math.max(55, Math.min(88, Math.round((evalRes.income / evalRes.totalAmount) * 100)));
      const overflowRatio = 100 - baseRatio;
      progressBarHtml = `
        <div class="alloc-bar-fill is-over-base" style="width:${baseRatio}%"></div>
        <div class="alloc-bar-overflow" style="width:${overflowRatio}%"></div>
      `;
    } else {
      const fillWidth = Math.max(0, Math.min(100, rawPct));
      progressBarHtml = `
        <div class="alloc-bar-fill ${isBalanced ? 'is-balanced' : ''}" style="width:${fillWidth}%"></div>
      `;
    }

    const statusPillHtml = isOver
      ? `<span class="alloc-status-pill is-over">Lebih ${fmt(evalRes.excessAmount)}</span>`
      : isBalanced
        ? `<span class="alloc-status-pill is-balanced">Seimbang</span>`
        : `<span class="alloc-status-pill is-safe">Sisa ${fmt(evalRes.remainingAmount)}</span>`;

    const warningHtml = isOver
      ? `<div class="alloc-warning-card">
           <div class="alloc-warning-head">
             <span class="alloc-warning-title">
               <i data-lucide="alert-circle" style="width:16px;height:16px"></i>
               Budget melebihi pemasukan
             </span>
             <span class="alloc-warning-excess">${fmt(evalRes.excessAmount)}</span>
           </div>
           <p class="alloc-warning-desc">
             ${
               evalRes.canAutoRebalance
                 ? `Kurangi alokasi sebesar <strong>${fmt(evalRes.excessAmount)}</strong> agar budget kembali seimbang.`
                 : `Kategori terkunci melebihi pemasukan. Buka kunci atau kurangi salah satu kategori terkunci.`
             }
           </p>
           ${
             evalRes.canAutoRebalance
               ? `<div class="alloc-warning-actions">
                    <button type="button" class="btn btn-primary btn-sm" data-rebalance="proportional">Sesuaikan Otomatis</button>
                    <button type="button" class="btn btn-outline btn-sm" data-action="manual-adjust">Atur Manual</button>
                  </div>
                  <button type="button" class="alloc-priority-link" data-rebalance="priority">Sesuaikan berdasarkan urutan prioritas</button>`
               : ''
           }
         </div>`
      : '';

    const explanationHtml = explanation
      ? `<div class="alloc-info-box">💡 ${escapeHtml(explanation)}</div>`
      : '';

    summaryContainerEl.innerHTML = `
      <div class="alloc-panel">
        <div class="alloc-summary-pair">
          <div class="alloc-stat-card">
            <span class="alloc-stat-lbl">Total Pemasukan</span>
            <span class="alloc-stat-val num-display">${fmt(evalRes.income)}</span>
          </div>
          <div class="alloc-stat-card ${isOver ? 'is-over' : 'is-allocated'}">
            <span class="alloc-stat-lbl">Total Alokasi</span>
            <span class="alloc-stat-val num-display">${fmt(evalRes.totalAmount)}</span>
          </div>
        </div>

        <div class="alloc-progress-card ${isOver ? 'is-over' : ''}">
          <div class="alloc-progress-head">
            <span class="alloc-progress-title">Status Alokasi</span>
            ${statusPillHtml}
          </div>
          <div class="alloc-bar-track" role="progressbar" aria-valuenow="${Math.round(evalRes.totalPercentage)}" aria-valuemin="0" aria-valuemax="100">
            ${progressBarHtml}
          </div>
          <div class="alloc-progress-foot num-display">
            <span>${fmt(evalRes.totalAmount)} dialokasikan</span>
            <span>Maks ${fmt(evalRes.income)}</span>
          </div>
          <div class="alloc-composition-row" title="Komposisi alokasi berdasarkan kategori terkunci dan fleksibel">
            <span class="alloc-comp-item">
              <span class="alloc-comp-dot is-locked"></span>
              Alokasi Terkunci <span class="alloc-comp-val">${evalRes.lockedPercentage}%</span>
            </span>
            <span class="alloc-comp-item">
              <span class="alloc-comp-dot is-flex"></span>
              Alokasi Fleksibel <span class="alloc-comp-val">${evalRes.adjustablePercentage}%</span>
            </span>
          </div>
        </div>

        ${warningHtml}
        ${explanationHtml}
      </div>
    `;

    summaryContainerEl.querySelectorAll('[data-rebalance]').forEach((btn) => {
      btn.onclick = () => {
        const strategy = btn.getAttribute('data-rebalance');
        const result = rebalanceAdjustableCategories(income, working, strategy);
        onChange(result.categories, result.explanation);
      };
    });

    const manualBtn = summaryContainerEl.querySelector('[data-action="manual-adjust"]');
    if (manualBtn) {
      manualBtn.onclick = () => {
        const firstFlexIdx = working.findIndex((c) => !c.locked);
        const targetIdx = firstFlexIdx >= 0 ? firstFlexIdx : 0;
        if (working.length) {
          setEditorExpandedIndex(listContainerEl, targetIdx);
          renderDynamicBudgetEditor({
            income,
            categories: working,
            summaryContainerEl,
            listContainerEl,
            explanation,
            onChange
          });
          const targetRow = listContainerEl.querySelector(`.dyn-cat-card[data-idx="${targetIdx}"]`);
          const amtInput = targetRow?.querySelector('.cat-amount');
          targetRow?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          amtInput?.focus();
          amtInput?.select();
        }
      };
    }
  }

  // Render scannable category allocation list (collapsed by default; expand to edit details)
  if (!working.length) {
    listContainerEl.innerHTML = '<p style="color:var(--muted);font-size:.92rem;padding:.6rem 0;text-align:center">Belum ada kategori. Tambahkan minimal satu.</p>';
    if (window.lucide) window.lucide.createIcons();
    return evalRes;
  }

  const maxPriority = Math.max(working.length, 5);
  const priorityOptions = (currentPriority) => Array.from({ length: maxPriority }, (_, k) => {
    const val = k + 1;
    return `<option value="${val}"${Number(currentPriority) === val ? ' selected' : ''}>Prioritas ${val}</option>`;
  }).join('');

  listContainerEl.innerHTML = working.map((c, i) => {
    const isExpanded = expandedIdx === i;
    const iconName = getCategoryIconName(c);
    const displayName = c.name ? escapeHtml(c.name) : 'Kategori Baru';

    return `
      <div class="dyn-cat-card ${c.locked ? 'is-locked' : ''} ${isExpanded ? 'is-expanded' : ''}" data-idx="${i}">
        <div class="dyn-cat-header" data-toggle-cat="${i}" role="button" tabindex="0" aria-expanded="${isExpanded ? 'true' : 'false'}">
          <div class="dyn-cat-left">
            <div class="dyn-cat-icon">
              <i data-lucide="${iconName}" style="width:18px;height:18px"></i>
            </div>
            <div class="dyn-cat-meta">
              <span class="dyn-cat-title">${displayName}</span>
              <span class="dyn-cat-status">
                <i data-lucide="${c.locked ? 'lock' : 'unlock'}" style="width:11px;height:11px"></i>
                ${c.locked ? 'Terkunci' : 'Fleksibel'}
              </span>
            </div>
          </div>
          <div class="dyn-cat-right">
            <span class="dyn-cat-nominal">${fmt(c.amount)}</span>
            <button type="button" class="dyn-cat-edit-btn" data-edit-btn="${i}" aria-label="Ubah ${displayName}">
              <i data-lucide="${isExpanded ? 'chevron-up' : 'pencil'}" style="width:15px;height:15px"></i>
            </button>
          </div>
        </div>

        <div class="dyn-cat-drawer">
          <div>
            <label class="dyn-field-lbl">Nama Kategori</label>
            <input type="text" class="input-field cat-name" placeholder="Contoh: Makan, Kos, Investasi" value="${escapeHtml(c.name)}" style="min-height:2.45rem;padding:0.45rem 0.75rem;font-size:0.92rem">
          </div>

          <div class="dyn-drawer-grid">
            <div>
              <label class="dyn-field-lbl">Nominal Alokasi</label>
              <input type="text" class="input-field cat-amount num-display" data-amt="${i}" inputmode="numeric" placeholder="Rp 0" value="Rp ${Math.round(c.amount || 0).toLocaleString('id-ID')}" style="min-height:2.45rem;padding:0.45rem 0.75rem;font-weight:700;font-size:0.94rem">
            </div>
            <div>
              <label class="dyn-field-lbl">Persentase</label>
              <div class="dyn-pct-wrap">
                <input type="number" step="0.5" min="0" max="100" class="input-field cat-pct num-display" data-pct="${i}" value="${c.percentage}" style="min-height:2.45rem;padding:0.45rem 0.5rem;font-size:0.92rem">
                <span class="dyn-pct-suffix">%</span>
              </div>
            </div>
          </div>

          <div class="dyn-drawer-controls">
            <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap">
              <label class="dyn-priority-wrap">
                <select class="dyn-priority-select cat-priority" data-priority="${i}" aria-label="Prioritas kategori">
                  ${priorityOptions(c.priority)}
                </select>
              </label>
              <button type="button" class="lock-pill-btn ${c.locked ? 'locked' : ''}" data-lock="${i}" title="Kunci kategori agar tidak berubah otomatis">
                <i data-lucide="${c.locked ? 'lock' : 'unlock'}" style="width:12px;height:12px"></i>
                ${c.locked ? 'Terkunci' : 'Fleksibel'}
              </button>
            </div>
            <button type="button" class="dyn-del-btn cat-del" data-del="${i}" aria-label="Hapus kategori">
              <i data-lucide="trash-2" style="width:13px;height:13px"></i>
              Hapus
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  if (window.lucide) window.lucide.createIcons();

  listContainerEl.querySelectorAll('.dyn-cat-card').forEach((card) => {
    const idx = parseInt(card.dataset.idx, 10);
    const header = card.querySelector('[data-toggle-cat]');
    const nameInput = card.querySelector('.cat-name');
    const titleEl = card.querySelector('.dyn-cat-title');
    const pctInput = card.querySelector('.cat-pct');
    const amtInput = card.querySelector('.cat-amount');
    const prioritySelect = card.querySelector('.cat-priority');
    const lockBtn = card.querySelector('[data-lock]');
    const delBtn = card.querySelector('[data-del]');

    const toggleExpand = () => {
      const nextExpanded = expandedIdx === idx ? null : idx;
      setEditorExpandedIndex(listContainerEl, nextExpanded);
      renderDynamicBudgetEditor({
        income,
        categories: working,
        summaryContainerEl,
        listContainerEl,
        explanation,
        onChange
      });
    };

    header.addEventListener('click', toggleExpand);
    header.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleExpand();
      }
    });

    nameInput.addEventListener('input', () => {
      working[idx].name = nameInput.value;
      if (categories[idx]) categories[idx].name = nameInput.value;
      if (titleEl) titleEl.textContent = nameInput.value.trim() || 'Kategori Baru';
    });

    pctInput.addEventListener('change', () => {
      const updated = updateCategoryPercentage(income, working, idx, pctInput.value);
      onChange(updated.categories, '');
    });

    amtInput.addEventListener('input', () => {
      const rawDigits = amtInput.value.replace(/\D/g, '');
      amtInput.value = rawDigits ? 'Rp ' + parseInt(rawDigits, 10).toLocaleString('id-ID') : '';
    });

    amtInput.addEventListener('change', () => {
      const updated = updateCategoryAmount(income, working, idx, parseRp(amtInput.value));
      onChange(updated.categories, '');
    });

    prioritySelect.addEventListener('change', () => {
      const nextPriority = parseInt(prioritySelect.value, 10) || idx + 1;
      const nextCats = working.map((item, k) => (k === idx ? { ...item, priority: nextPriority } : item));
      onChange(nextCats, '');
    });

    lockBtn.onclick = () => {
      const updated = toggleCategoryLock(income, working, idx);
      onChange(updated.categories, '');
    };

    delBtn.onclick = () => {
      setEditorExpandedIndex(listContainerEl, null);
      const next = working.filter((_, k) => k !== idx);
      onChange(next, '');
    };
  });

  return evalRes;
}

/* =======================================================
   CONDITIONAL HOUSING ONBOARDING FLOW
   ======================================================= */
let obStepIndex = 0;
let obData = {};
let obComputedCategories = [];
let obReviewExplanation = '';
let skippedStepIds = new Set();

function initOnboarding() {
  // CRITICAL FIX: Explicitly show #onboardingScreen and hide #authScreen & #mainApp
  document.getElementById('authScreen')?.classList.add('hidden');
  document.getElementById('mainApp')?.classList.add('hidden');
  document.getElementById('onboardingScreen')?.classList.remove('hidden');

  obStepIndex = 0;
  obData = {};
  obComputedCategories = [];
  obReviewExplanation = '';
  skippedStepIds.clear();

  document.getElementById('obReviewWrap').classList.add('hidden');
  document.getElementById('obStepContainer').classList.remove('hidden');
  document.getElementById('obNavBtns').classList.remove('hidden');
  document.getElementById('obError').classList.remove('hidden');
  renderOb('forward');
}

function renderOb(direction = 'forward') {
  const activeSteps = getActiveOnboardingSteps(obData);
  if (obStepIndex >= activeSteps.length) obStepIndex = Math.max(0, activeSteps.length - 1);
  const s = activeSteps[obStepIndex];
  if (!s) return;

  document.getElementById('obStepLabel').innerHTML = `Langkah ${obStepIndex + 1} dari ${activeSteps.length}`;
  document.getElementById('obProgressFill').style.width = `${((obStepIndex + 1) / activeSteps.length) * 100}%`;
  document.getElementById('obQuestion').innerHTML = s.q;
  document.getElementById('obError').textContent = '';
  document.getElementById('obBack').classList.toggle('hidden', obStepIndex === 0);
  document.getElementById('obNext').textContent = obStepIndex === activeSteps.length - 1 ? 'Lihat Ringkasan' : 'Lanjut';
  document.getElementById('obSkip').classList.toggle('hidden', Boolean(s.required));

  const stepContainer = document.getElementById('obStepContainer');
  stepContainer.classList.remove('enter-from-right', 'enter-from-left');
  void stepContainer.offsetWidth;
  stepContainer.classList.add(direction === 'back' ? 'enter-from-left' : 'enter-from-right');

  const c = document.getElementById('obContent');
  const existingVal = skippedStepIds.has(s.id) ? null : obData[s.key];

  if (s.type === 'currency') {
    c.innerHTML = `<input type="text" class="input-field num-display" id="obInput" inputmode="numeric" placeholder="Rp 0" style="font-size:1.45rem;font-weight:700">`;
    const inp = document.getElementById('obInput');
    if (existingVal && Number(existingVal) > 0) inp.value = 'Rp ' + Number(existingVal).toLocaleString('id-ID');
    inp.addEventListener('input', () => {
      const v = inp.value.replace(/\D/g, '');
      inp.value = v ? 'Rp ' + parseInt(v, 10).toLocaleString('id-ID') : '';
    });
  } else if (s.type === 'options') {
    c.innerHTML = `<div class="ob-options">` + s.options.map((o) =>
      `<div class="ob-option${existingVal === o ? ' selected' : ''}" data-val="${escapeHtml(o)}">${escapeHtml(o)}</div>`
    ).join('') + `</div>`;
    c.querySelectorAll('.ob-option').forEach((el) => {
      el.onclick = () => {
        c.querySelectorAll('.ob-option').forEach((x) => x.classList.remove('selected'));
        el.classList.add('selected');
      };
    });
  } else if (s.type === 'custom_numeric') {
    c.innerHTML = `<input type="number" class="input-field num-display" id="obInput" placeholder="Masukkan jumlah hari (Contoh: 5)" style="font-size:1.4rem;font-weight:600">`;
    const inp = document.getElementById('obInput');
    if (existingVal) inp.value = existingVal;
  } else if (s.type === 'dual') {
    c.innerHTML = `
      <input type="text" class="input-field" id="obDual1" inputmode="numeric" placeholder="${escapeHtml(s.label1)}" style="margin-bottom:.65rem">
      <input type="text" class="input-field num-display" id="obDual2" inputmode="numeric" placeholder="${escapeHtml(s.label2)}">
    `;
    if (Array.isArray(existingVal)) {
      document.getElementById('obDual1').value = existingVal[0] || '';
      document.getElementById('obDual2').value = existingVal[1] ? 'Rp ' + Number(existingVal[1]).toLocaleString('id-ID') : '';
    }
    document.getElementById('obDual2').addEventListener('input', function () {
      const v = this.value.replace(/\D/g, '');
      this.value = v ? 'Rp ' + parseInt(v, 10).toLocaleString('id-ID') : '';
    });
  } else if (s.type === 'dual_select') {
    const sel1 = existingVal?.source || s.options1[0];
    const sel2 = existingVal?.frequency || s.options2[0];
    c.innerHTML = `
      <label style="display:block;font-size:0.85rem;font-weight:600;color:var(--muted);margin-bottom:0.35rem">${escapeHtml(s.label1)}</label>
      <select class="input-field" id="obDualSel1" style="margin-bottom:0.85rem">
        ${s.options1.map((o) => `<option value="${escapeHtml(o)}"${sel1 === o ? ' selected' : ''}>${escapeHtml(o)}</option>`).join('')}
      </select>
      <label style="display:block;font-size:0.85rem;font-weight:600;color:var(--muted);margin-bottom:0.35rem">${escapeHtml(s.label2)}</label>
      <select class="input-field" id="obDualSel2">
        ${s.options2.map((o) => `<option value="${escapeHtml(o)}"${sel2 === o ? ' selected' : ''}>${escapeHtml(o)}</option>`).join('')}
      </select>
    `;
  }
}

function getObValue(step) {
  if (step.type === 'currency') return parseRp(document.getElementById('obInput')?.value);
  if (step.type === 'custom_numeric') {
    const raw = document.getElementById('obInput')?.value;
    return raw ? parseInt(raw, 10) : null;
  }
  if (step.type === 'options') {
    const sel = document.querySelector('.ob-option.selected');
    return sel ? sel.dataset.val : null;
  }
  if (step.type === 'dual') {
    return [
      parseInt(document.getElementById('obDual1')?.value || '0', 10) || 0,
      parseRp(document.getElementById('obDual2')?.value)
    ];
  }
  if (step.type === 'dual_select') {
    return {
      source: document.getElementById('obDualSel1')?.value || null,
      frequency: document.getElementById('obDualSel2')?.value || null
    };
  }
  return null;
}

function advanceOnboarding() {
  const activeSteps = getActiveOnboardingSteps(obData);
  if (obStepIndex < activeSteps.length - 1) {
    obStepIndex += 1;
    renderOb('forward');
  } else {
    showCategoryReview();
  }
}

document.getElementById('obNext').onclick = () => {
  const activeSteps = getActiveOnboardingSteps(obData);
  const step = activeSteps[obStepIndex];
  const val = getObValue(step);
  const errorMsg = validateOnboardingStep(step, val);
  if (errorMsg) {
    document.getElementById('obError').textContent = errorMsg;
    return;
  }
  skippedStepIds.delete(step.id);
  obData = applyOnboardingAnswer(obData, step.key, val);
  advanceOnboarding();
};

document.getElementById('obSkip').onclick = () => {
  const activeSteps = getActiveOnboardingSteps(obData);
  const step = activeSteps[obStepIndex];
  if (!step || step.required) return;
  skippedStepIds.add(step.id);
  obData = applyOnboardingAnswer(obData, step.key, null);
  advanceOnboarding();
};

document.getElementById('obBack').onclick = () => {
  if (obStepIndex > 0) {
    obStepIndex -= 1;
    renderOb('back');
  }
};

function renderOnboardingBudgetReview() {
  const income = Number(obData.income) || 0;
  renderDynamicBudgetEditor({
    income,
    categories: obComputedCategories,
    summaryContainerEl: document.getElementById('obAllocSummary'),
    listContainerEl: document.getElementById('obCatList'),
    explanation: obReviewExplanation,
    onChange: (nextCats, explanation) => {
      obComputedCategories = nextCats;
      obReviewExplanation = explanation || '';
      document.getElementById('obReviewError').textContent = '';
      renderOnboardingBudgetReview();
    }
  });
}

function showCategoryReview() {
  const structured = buildStructuredOnboardingRecord(obData);
  const initialEval = buildInitialDynamicBudget(structured);
  obComputedCategories = initialEval.categories;
  obReviewExplanation = '';
  setEditorExpandedIndex(document.getElementById('obCatList'), null);

  document.getElementById('obStepLabel').textContent = 'Langkah terakhir — Alokasi Budget Dinamis';
  document.getElementById('obProgressFill').style.width = '100%';
  document.getElementById('obStepContainer').classList.add('hidden');
  document.getElementById('obNavBtns').classList.add('hidden');
  document.getElementById('obError').classList.add('hidden');
  document.getElementById('obReviewError').textContent = '';

  const rev = document.getElementById('obReviewWrap');
  rev.classList.remove('hidden');
  rev.classList.add('enter-from-right');
  renderOnboardingBudgetReview();
}

document.getElementById('obAddCatRow').onclick = () => {
  obComputedCategories.push({
    name: '',
    amount: 0,
    budget: 0,
    percentage: 0,
    locked: false,
    priority: obComputedCategories.length + 1
  });
  const obListEl = document.getElementById('obCatList');
  setEditorExpandedIndex(obListEl, obComputedCategories.length - 1);
  renderOnboardingBudgetReview();
  obListEl?.querySelector(`.dyn-cat-card[data-idx="${obComputedCategories.length - 1}"] .cat-name`)?.focus();
};

document.getElementById('obReviewBack').onclick = () => {
  document.getElementById('obReviewWrap').classList.add('hidden');
  document.getElementById('obStepContainer').classList.remove('hidden');
  document.getElementById('obNavBtns').classList.remove('hidden');
  document.getElementById('obError').classList.remove('hidden');
  const activeSteps = getActiveOnboardingSteps(obData);
  obStepIndex = Math.max(0, activeSteps.length - 1);
  renderOb('back');
};

document.getElementById('obReviewFinish').onclick = async () => {
  const errEl = document.getElementById('obReviewError');
  const finishBtn = document.getElementById('obReviewFinish');
  errEl.textContent = '';

  const structured = buildStructuredOnboardingRecord(obData);
  const cleaned = obComputedCategories
    .map((c) => ({ ...c, name: String(c.name || '').trim() }))
    .filter((c) => c.name.length > 0);

  const check = validateBudgetForSave(structured.income, cleaned);
  if (!check.valid) {
    errEl.textContent = check.errors[0];
    return;
  }

  finishBtn.disabled = true;
  const origLabel = finishBtn.textContent;
  finishBtn.textContent = 'Menyimpan terenkripsi...';

  try {
    const savedState = await persistOnboarding({
      raw: structured,
      categories: check.evaluation.categories,
      incomeCategories: state.incomeCategories
    });
    hydrateStateFromServer(savedState);
    renderChatHistory();
    showApp();
  } catch (err) {
    errEl.textContent = err.message || 'Gagal menyimpan onboarding ke Firebase.';
  } finally {
    finishBtn.disabled = false;
    finishBtn.textContent = origLabel;
  }
};

function showApp() {
  document.getElementById('authScreen')?.classList.add('hidden');
  document.getElementById('onboardingScreen')?.classList.add('hidden');
  document.getElementById('mainApp')?.classList.remove('hidden');

  applySkeleton(true);
  const activeNav = document.querySelector('.nav-item.active');
  if (activeNav) setTimeout(() => updateNavIndicator(activeNav), 60);

  setTimeout(() => {
    applySkeleton(false);
    renderDashboard();
    renderSettingsProfile();
    observeReveals();
    if (activeNav) updateNavIndicator(activeNav);
  }, 300);
}

/* =======================================================
   NAVIGATION WITH DIRECTIONAL SLIDE & SLIDING INDICATOR
   ======================================================= */
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.onclick = () => {
    const targetIdx = parseInt(btn.dataset.index || '0', 10);
    const direction = targetIdx >= currentNavIndex ? 'enter-from-right' : 'enter-from-left';
    currentNavIndex = targetIdx;

    document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    updateNavIndicator(btn);

    document.querySelectorAll('.page').forEach((p) => {
      p.classList.remove('active', 'enter-from-right', 'enter-from-left');
    });
    const targetPage = document.getElementById(btn.dataset.page);
    targetPage.classList.add('active', direction);

    window.scrollTo({ top: 0, behavior: 'smooth' });

    if (btn.dataset.page === 'pageDashboard') { renderDashboard(); observeReveals(); }
    if (btn.dataset.page === 'pageTransaction') renderTxList();
    if (btn.dataset.page === 'pageGoals') renderGoals();
    if (btn.dataset.page === 'pageSettings') renderSettingsProfile();
    if (btn.dataset.page === 'pageChatAI') renderChatHistory();
  };
});

/* =======================================================
   FINANCIAL CALCULATIONS & DASHBOARD
   ======================================================= */
function getBalance() { return getTotal('income') - getTotal('expense'); }
function getTotal(type) { return state.transactions.filter((t) => t.type === type).reduce((s, t) => s + (Number(t.amount) || 0), 0); }
function getCatSpent(name) { return state.transactions.filter((t) => t.type === 'expense' && t.category === name).reduce((s, t) => s + (Number(t.amount) || 0), 0); }

function isSameLocalDay(dateA, dateB) {
  return dateA.getFullYear() === dateB.getFullYear()
    && dateA.getMonth() === dateB.getMonth()
    && dateA.getDate() === dateB.getDate();
}

function isJajanCategory(name) {
  const n = String(name || '').toLowerCase();
  return n.includes('makan') || n.includes('jajan') || n.includes('snack') || n.includes('minum') || n.includes('kopi') || n.includes('kuliner') || n.includes('food');
}

function isNonConsumptionCategory(name) {
  const n = String(name || '').toLowerCase();
  return n.includes('investasi') || n.includes('dana darurat') || n.includes('darurat') || n.includes('tabungan') || n.includes('saving') || n.includes('saham') || n.includes('reksadana') || n.includes('emas') || n.includes('kos') || n.includes('kontrak') || n.includes('apartemen') || n.includes('sewa');
}

function getTotalRemainingBudget() {
  if (!state.onboarding?.categories) return 0;
  return state.onboarding.categories.reduce((sum, cat) => {
    const spent = getCatSpent(cat.name);
    return sum + Math.max(0, (cat.budget || cat.amount || 0) - spent);
  }, 0);
}

function getRawUnallocatedMoney() {
  if (!state.onboarding?.categories) return 0;
  return getBalance() - getTotalRemainingBudget();
}

function getUnallocatedMoney() { return Math.max(0, getRawUnallocatedMoney()); }
function getBudgetDeficit() { return Math.max(0, -getRawUnallocatedMoney()); }

function calculateJajanAman(now = new Date()) {
  const totalDaysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const sisaHari = Math.max(1, totalDaysInMonth - now.getDate() + 1);
  if (!state.onboarding?.categories?.length) {
    return { jajanAman: 0, jatahHarian: 0, spentToday: 0, overToday: 0, sisaHari, sourceLabel: 'Belum ada budget' };
  }

  let matchedCats = state.onboarding.categories.filter((c) => isJajanCategory(c.name) && (c.budget || 0) > 0);
  let sourceLabel = 'Basis: Budget Makan/Jajan';

  if (!matchedCats.length) {
    matchedCats = state.onboarding.categories.filter((c) => !isNonConsumptionCategory(c.name) && (c.budget || 0) > 0);
    sourceLabel = 'Basis: Budget Harian';
  }

  const totalJajanBudget = matchedCats.reduce((sum, c) => sum + (c.budget || 0), 0);
  if (totalJajanBudget <= 0) {
    return { jajanAman: 0, jatahHarian: 0, spentToday: 0, overToday: 0, sisaHari, sourceLabel: 'Atur budget Makan/Jajan dulu' };
  }

  const matchedNames = new Set(matchedCats.map((c) => c.name));
  let spentBeforeToday = 0;
  let spentToday = 0;

  state.transactions.forEach((t) => {
    if (t.type !== 'expense' || !matchedNames.has(t.category)) return;
    const txDate = new Date(t.date);
    if (isSameLocalDay(txDate, now)) spentToday += t.amount;
    else if (txDate < now) spentBeforeToday += t.amount;
  });

  const currentBalance = Math.max(0, getBalance());
  const balanceStartOfDay = currentBalance + spentToday;
  const sisaBudgetAwalHariIni = Math.min(Math.max(0, totalJajanBudget - spentBeforeToday), balanceStartOfDay);
  const jatahHarian = Math.round(sisaBudgetAwalHariIni / sisaHari);
  const rawRemainingToday = jatahHarian - spentToday;
  const jajanAman = Math.min(Math.max(0, rawRemainingToday), currentBalance);
  const overToday = rawRemainingToday < 0 ? Math.abs(rawRemainingToday) : 0;

  return { jajanAman, jatahHarian, spentToday, overToday, sisaHari, sourceLabel };
}

function renderDashboard() {
  const inc = getTotal('income');
  const exp = getTotal('expense');
  const bal = getBalance();
  const unallocated = getUnallocatedMoney();
  const budgetDeficit = getBudgetDeficit();

  document.getElementById('dashBalance').textContent = fmt(bal);
  document.getElementById('dashIncome').textContent = fmt(inc);
  document.getElementById('dashExpense').textContent = fmt(exp);

  const jajanInfo = calculateJajanAman();
  document.getElementById('dashJajanAman').textContent = fmt(jajanInfo.jajanAman);
  document.getElementById('dashSisaHariVal').textContent = jajanInfo.sisaHari + ' hari';
  const jajanMetaEl = document.getElementById('dashJajanMeta');
  if (jajanMetaEl) {
    if (jajanInfo.overToday > 0) {
      jajanMetaEl.textContent = `Melebihi jatah hari ini ${fmt(jajanInfo.overToday)} (Terpakai: ${fmt(jajanInfo.spentToday)})`;
      jajanMetaEl.style.color = 'var(--red)';
    } else if (jajanInfo.spentToday > 0) {
      jajanMetaEl.textContent = `Terpakai hari ini: ${fmt(jajanInfo.spentToday)} / Jatah: ${fmt(jajanInfo.jatahHarian)}`;
      jajanMetaEl.style.color = 'var(--muted)';
    } else {
      jajanMetaEl.textContent = jajanInfo.sourceLabel;
      jajanMetaEl.style.color = 'var(--muted)';
    }
  }

  const unallocatedCard = document.getElementById('tourUangDingin');
  const btnAlloc = document.getElementById('btnTriggerAllocation');
  const badgeAlloc = document.getElementById('unallocatedBadge');

  if (budgetDeficit > 0) {
    unallocatedCard.className = 'card card-red-tint card-interactive';
    unallocatedCard.querySelector('p:first-child').innerHTML = '⚠️ Alokasi Budget Berlebih';
    document.getElementById('dashUnallocated').textContent = fmt(budgetDeficit);
    document.getElementById('dashUnallocated').style.color = 'var(--red)';
    btnAlloc.className = 'btn btn-red btn-sm';
    btnAlloc.textContent = 'Atur Budget';
    badgeAlloc.classList.remove('hidden');
    badgeAlloc.style.background = 'rgba(239, 68, 68, 0.16)';
    badgeAlloc.style.color = 'var(--red)';
    badgeAlloc.textContent = 'Total sisa budget melebihi saldo riil kamu.';
  } else if (unallocated === 0) {
    unallocatedCard.className = 'card card-neutral-tint card-interactive';
    unallocatedCard.querySelector('p:first-child').innerHTML = '💡 Uang Dingin';
    document.getElementById('dashUnallocated').textContent = fmt(0);
    document.getElementById('dashUnallocated').style.color = 'var(--muted)';
    btnAlloc.className = 'btn btn-outline btn-sm';
    btnAlloc.textContent = 'Kelola';
    badgeAlloc.classList.remove('hidden');
    badgeAlloc.style.background = 'var(--cyan-soft)';
    badgeAlloc.style.color = 'var(--cyan-dark)';
    badgeAlloc.textContent = 'Semua uang sudah memiliki alokasi.';
  } else {
    unallocatedCard.className = 'card card-cyan-tint card-interactive';
    unallocatedCard.querySelector('p:first-child').innerHTML = '💡 Uang Dingin';
    document.getElementById('dashUnallocated').textContent = fmt(unallocated);
    document.getElementById('dashUnallocated').style.color = 'var(--cyan-dark)';
    btnAlloc.className = 'btn btn-primary btn-sm';
    btnAlloc.textContent = 'Alokasikan';
    badgeAlloc.classList.remove('hidden');
    badgeAlloc.style.background = 'var(--yellow)';
    badgeAlloc.style.color = '#0b192c';
    badgeAlloc.textContent = 'Ada uang yang belum dialokasikan loh!';
  }

  const sr = inc > 0 ? Math.round(((inc - exp) / inc) * 100) : 0;
  document.getElementById('dashSavingRate').textContent = sr + '%';

  const bc = document.getElementById('budgetCatsContainer');
  if (!state.onboarding?.categories?.length) {
    bc.innerHTML = '<p style="color:var(--muted);font-size:.95rem">Belum ada kategori budget.</p>';
  } else {
    bc.innerHTML = state.onboarding.categories.map((cat) => {
      const budgetAmt = cat.budget || cat.amount || 0;
      const spent = getCatSpent(cat.name);
      const pct = budgetAmt > 0 ? Math.round((spent / budgetAmt) * 100) : 0;
      const color = pct >= 100 ? 'var(--red)' : pct >= 80 ? 'var(--yellow-dark)' : 'var(--cyan)';
      const status = pct >= 100 ? 'Melebihi Budget' : pct >= 80 ? 'Perhatian' : 'Aman';
      const lockBadge = cat.locked
        ? '<span style="font-size:.72rem;padding:0.12rem 0.45rem;border-radius:999px;background:var(--cyan-soft);color:var(--cyan-dark);font-weight:700;margin-left:0.35rem">🔒 Prioritas</span>'
        : '';
      const pctShare = cat.percentage ? ` • ${cat.percentage}% pemasukan` : '';

      return `<div class="card card-interactive" style="margin-bottom:.65rem;padding:1.1rem">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem">
          <span style="font-weight:700;font-size:1.02rem">${escapeHtml(cat.name)}${lockBadge}</span>
          <span style="font-size:.82rem;color:${color};font-weight:700;white-space:nowrap">${status}</span>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:.84rem;color:var(--muted);margin-top:.3rem" class="num-display">
          <span>${fmt(spent)} / ${fmt(budgetAmt)}${pctShare}</span>
          <span>${pct}%</span>
        </div>
        <div class="progress-bar"><div class="fill" style="width:${Math.min(pct, 100)}%;background:${color}"></div></div>
      </div>`;
    }).join('');
  }
  renderInsights();
  drawPieChart();
}

function renderInsights() {
  const ins = [];
  if (state.onboarding?.raw?.pays_rent && state.onboarding.raw.monthly_rent > 0) {
    ins.push(`Biaya tempat tinggal (${escapeHtml(state.onboarding.raw.housing_type)}) sebesar <strong>${fmt(state.onboarding.raw.monthly_rent)}/bulan</strong> sudah diamankan sebagai pengeluaran tetap.`);
  }

  let maxCat = '';
  let maxAmt = 0;
  if (state.onboarding?.categories) {
    state.onboarding.categories.forEach((c) => {
      const s = getCatSpent(c.name);
      if (s > maxAmt) { maxAmt = s; maxCat = c.name; }
      if ((c.budget || 0) > 0 && s > c.budget) {
        ins.push(`Kategori <strong>${escapeHtml(c.name)}</strong> sudah melewati batas budget sebesar ${fmt(s - c.budget)}.`);
      }
    });
  }
  if (maxCat && maxAmt > 0) {
    ins.push(`Pengeluaran terbesar kamu saat ini ada di <strong>${escapeHtml(maxCat)}</strong> (${fmt(maxAmt)}).`);
  }

  document.getElementById('insightsContainer').innerHTML = ins.length
    ? ins.map((i) => `<div class="insight-card fade-in" style="margin-bottom:0.55rem">💡 ${i}</div>`).join('')
    : '<p style="font-size:.92rem;color:var(--muted)">Catat pengeluaran pertama kamu untuk melihat insight otomatis.</p>';
}

function drawPieChart() {
  const canvas = document.getElementById('pieChart');
  if (!canvas) return;
  const w = canvas.offsetWidth;
  const h = 220;
  if (!w) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  if (!state.onboarding?.categories) return;
  const cats = state.onboarding.categories;
  const vals = cats.map((c) => getCatSpent(c.name));
  const total = vals.reduce((s, v) => s + v, 0);
  if (!total) {
    ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--muted');
    ctx.font = '14px Outfit, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Belum ada data pengeluaran', w / 2, h / 2);
    return;
  }

  const colors = ['#0cc0df', '#ffde59', '#0891b2', '#f59e0b', '#38bdf8', '#10b981'];
  const legendW = Math.min(160, Math.max(125, w * 0.42));
  const cx = Math.max(76, (w - legendW) / 2);
  const cy = h / 2;
  const r = Math.max(42, Math.min(cx - 12, h / 2 - 14));
  let startAngle = -Math.PI / 2;

  vals.forEach((v, i) => {
    if (!v) return;
    const slice = (v / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, startAngle, startAngle + slice);
    ctx.fillStyle = colors[i % colors.length];
    ctx.fill();
    startAngle += slice;
  });

  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.52, 0, Math.PI * 2);
  ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--card-solid');
  ctx.fill();

  const lx = w - legendW + 8;
  let ly = 26;
  ctx.font = '600 12px Outfit, sans-serif';
  ctx.textAlign = 'left';
  cats.forEach((c, i) => {
    if (!vals[i]) return;
    ctx.fillStyle = colors[i % colors.length];
    ctx.beginPath();
    ctx.roundRect(lx, ly - 9, 11, 11, 3);
    ctx.fill();
    ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--text');
    ctx.fillText(`${c.name} ${Math.round((vals[i] / total) * 100)}%`, lx + 17, ly);
    ly += 22;
  });
}

/* =======================================================
   PERSONALIZED AI FINANCIAL ASSISTANT CHAT
   ======================================================= */
function renderChatHistory() {
  const container = document.getElementById('chatBoxContainer');
  const badge = document.getElementById('aiContextStatusBadge');
  if (!container) return;

  if (badge) {
    badge.textContent = state.onboarding
      ? '🔒 Konteks Onboarding & Budget Aktif'
      : '🔒 Terenkripsi • Lengkapi Onboarding';
  }

  container.innerHTML = '';
  const welcome = document.createElement('div');
  welcome.className = 'msg-bubble msg-ai';
  welcome.textContent = 'Halo! Saya asisten AI SavingPocket. Saya sudah terhubung dengan profil keuangan kamu. Tanyakan soal strategi menabung, kelayakan investasi, atau evaluasi budget kamu hari ini! 📊';
  container.appendChild(welcome);

  (state.aiHistory || []).forEach((turn) => {
    const bubble = document.createElement('div');
    bubble.className = `msg-bubble ${turn.role === 'user' ? 'msg-user' : 'msg-ai'}`;
    if (turn.role === 'user') {
      bubble.textContent = turn.text;
    } else if (window.marked) {
      bubble.innerHTML = sanitizeRenderedHtml(window.marked.parse(turn.text || ''));
    } else {
      bubble.textContent = turn.text;
    }
    container.appendChild(bubble);
  });

  container.scrollTop = container.scrollHeight;
}

async function sendAIChatMessage() {
  const inp = document.getElementById('aiChatPrompt');
  const sendBtn = document.getElementById('btnSendChatAI');
  const text = inp.value.trim();
  if (!text) return;

  const container = document.getElementById('chatBoxContainer');
  const userDiv = document.createElement('div');
  userDiv.className = 'msg-bubble msg-user fade-in';
  userDiv.textContent = text;
  container.appendChild(userDiv);
  inp.value = '';
  container.scrollTop = container.scrollHeight;

  const loadingDiv = document.createElement('div');
  loadingDiv.className = 'msg-bubble msg-ai fade-in italic';
  loadingDiv.style.color = 'var(--muted)';
  loadingDiv.textContent = 'SavingPocket AI sedang menganalisis data keuangan terenkripsi kamu...';
  container.appendChild(loadingDiv);
  container.scrollTop = container.scrollHeight;

  sendBtn.disabled = true;
  try {
    // Server fetches & decrypts the latest Firestore context strictly for the authenticated UID
    const data = await sendPersonalizedAiChat(text);
    if (container.contains(loadingDiv)) container.removeChild(loadingDiv);

    const aiDiv = document.createElement('div');
    aiDiv.className = 'msg-bubble msg-ai fade-in';
    const replyText = data.reply || data?.candidates?.[0]?.content?.parts?.[0]?.text || '';

    if (replyText) {
      aiDiv.innerHTML = window.marked
        ? sanitizeRenderedHtml(window.marked.parse(replyText))
        : escapeHtml(replyText);
      state.aiHistory.push({ role: 'user', text }, { role: 'model', text: replyText });
    } else {
      aiDiv.textContent = 'Format balasan AI tidak dikenali.';
    }

    container.appendChild(aiDiv);
    container.scrollTop = container.scrollHeight;
  } catch (error) {
    if (container.contains(loadingDiv)) container.removeChild(loadingDiv);
    const errDiv = document.createElement('div');
    errDiv.className = 'msg-bubble msg-ai fade-in';
    errDiv.style.color = 'var(--red)';
    errDiv.textContent = error.message || 'Terjadi kesalahan saat menghubungi SavingPocket AI.';
    container.appendChild(errDiv);
    container.scrollTop = container.scrollHeight;
  } finally {
    sendBtn.disabled = false;
  }
}

document.getElementById('aiChatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  sendAIChatMessage();
});

document.getElementById('aiChatPrompt').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendAIChatMessage();
  }
});

/* =======================================================
   2-WAY QUICK ALLOCATION FLOW (UANG DINGIN <-> KATEGORI)
   ======================================================= */
let currentSelectedAllocIdx = null;
let currentAllocMode = 'add';

function renderAllocationListModal() {
  const available = getUnallocatedMoney();
  const deficit = getBudgetDeficit();
  const poolLabel = document.getElementById('allocPoolLabel');
  const poolVal = document.getElementById('allocAvailablePool');
  const poolBanner = document.getElementById('allocPoolBanner');

  if (deficit > 0) {
    poolLabel.textContent = 'Defisit Alokasi Budget:';
    poolVal.textContent = fmt(deficit);
    poolVal.style.color = 'var(--red)';
    poolBanner.style.background = 'rgba(239, 68, 68, 0.1)';
    poolBanner.style.borderColor = 'rgba(239, 68, 68, 0.3)';
  } else {
    poolLabel.textContent = 'Uang Dingin Tersedia:';
    poolVal.textContent = fmt(available);
    poolVal.style.color = 'var(--cyan-dark)';
    poolBanner.style.background = 'var(--cyan-soft)';
    poolBanner.style.borderColor = 'var(--border)';
  }

  const container = document.getElementById('allocCategoryContainer');
  if (!state.onboarding?.categories?.length) {
    container.innerHTML = '<p style="color:var(--muted);font-size:.92rem;text-align:center;padding:1rem">Belum ada kategori budget.</p>';
    return;
  }

  container.innerHTML = state.onboarding.categories.map((c, i) => {
    const spent = getCatSpent(c.name);
    const remaining = Math.max(0, (c.budget || 0) - spent);
    return `
      <div onclick="openAllocInputPopup(${i})" class="p-3.5 rounded-2xl flex justify-between items-center cursor-pointer transition" style="background:var(--bg);border:1.5px solid var(--border-subtle)">
        <div class="flex flex-col">
          <span class="font-bold text-base">${escapeHtml(c.name)} ${c.locked ? '🔒' : ''}</span>
          <span class="text-xs num-display" style="color:var(--muted)">Budget: ${fmt(c.budget)} (${c.percentage || 0}%) • Sisa: ${fmt(remaining)}</span>
        </div>
        <span class="text-xs font-bold px-3 py-1.5 rounded-full flex items-center gap-1" style="background:var(--cyan-soft);color:var(--cyan-dark)">Kelola <i data-lucide="chevron-right" style="width:14px;height:14px"></i></span>
      </div>
    `;
  }).join('');
  if (window.lucide) window.lucide.createIcons();
}

document.getElementById('btnTriggerAllocation').onclick = () => {
  renderAllocationListModal();
  openModal('allocationModal');
};

document.getElementById('allocOpenBudgetManage').onclick = () => {
  closeModal('allocationModal');
  setTimeout(() => document.getElementById('btnEditBudget').click(), 200);
};

function setAllocMode(mode) {
  currentAllocMode = mode;
  const btnAdd = document.getElementById('btnAllocModeAdd');
  const btnWithdraw = document.getElementById('btnAllocModeWithdraw');
  const confirmBtn = document.getElementById('btnConfirmAllocInput');
  const errorEl = document.getElementById('allocInputError');
  errorEl.classList.add('hidden');

  if (mode === 'add') {
    btnAdd.className = 'btn btn-primary btn-sm';
    btnWithdraw.className = 'btn btn-outline btn-sm';
    confirmBtn.textContent = 'Tambah Alokasi';
  } else {
    btnAdd.className = 'btn btn-outline btn-sm';
    btnWithdraw.className = 'btn btn-yellow btn-sm';
    confirmBtn.textContent = 'Tarik ke Uang Dingin';
  }

  if (currentSelectedAllocIdx !== null && state.onboarding?.categories?.[currentSelectedAllocIdx]) {
    const cat = state.onboarding.categories[currentSelectedAllocIdx];
    const spent = getCatSpent(cat.name);
    const remaining = Math.max(0, (cat.budget || 0) - spent);
    const pool = getUnallocatedMoney();
    document.getElementById('allocInputMeta').textContent = mode === 'add'
      ? `Budget: ${fmt(cat.budget)} • Uang Dingin tersedia: ${fmt(pool)}`
      : `Budget: ${fmt(cat.budget)} • Sisa bisa ditarik: ${fmt(remaining)}`;
  }
}

document.getElementById('btnAllocModeAdd').onclick = () => setAllocMode('add');
document.getElementById('btnAllocModeWithdraw').onclick = () => setAllocMode('withdraw');

window.openAllocInputPopup = function (idx) {
  currentSelectedAllocIdx = idx;
  const cat = state.onboarding.categories[idx];
  document.getElementById('allocInputTitle').textContent = `Atur Alokasi: ${cat.name}`;
  document.getElementById('allocTargetAmount').value = '';
  document.getElementById('allocInputError').classList.add('hidden');

  setAllocMode(getUnallocatedMoney() > 0 ? 'add' : 'withdraw');
  closeModal('allocationModal');
  setTimeout(() => openModal('allocInputModal'), 200);
};

window.applyAllocPercentage = function (pct) {
  const errorEl = document.getElementById('allocInputError');
  if (currentSelectedAllocIdx === null || !state.onboarding?.categories?.[currentSelectedAllocIdx]) return;
  const cat = state.onboarding.categories[currentSelectedAllocIdx];
  const base = currentAllocMode === 'add'
    ? getUnallocatedMoney()
    : Math.max(0, (cat.budget || 0) - getCatSpent(cat.name));

  if (base <= 0) {
    errorEl.textContent = currentAllocMode === 'add'
      ? 'Tidak ada uang dingin tersisa untuk dialokasikan.'
      : 'Tidak ada sisa budget yang dapat ditarik dari kategori ini.';
    errorEl.classList.remove('hidden');
    return;
  }
  const calculatedAmount = Math.round(base * (pct / 100));
  document.getElementById('allocTargetAmount').value = 'Rp ' + calculatedAmount.toLocaleString('id-ID');
  errorEl.classList.add('hidden');
};

document.getElementById('allocTargetAmount').addEventListener('input', function () {
  const v = this.value.replace(/\D/g, '');
  this.value = v ? 'Rp ' + parseInt(v, 10).toLocaleString('id-ID') : '';
});

document.getElementById('btnConfirmAllocInput').onclick = async () => {
  const amt = parseRp(document.getElementById('allocTargetAmount').value);
  const errorEl = document.getElementById('allocInputError');
  const btn = document.getElementById('btnConfirmAllocInput');
  if (currentSelectedAllocIdx === null || !state.onboarding?.categories?.[currentSelectedAllocIdx]) return;

  const updatedCats = state.onboarding.categories.map((c) => ({ ...c }));
  const cat = updatedCats[currentSelectedAllocIdx];

  if (amt <= 0) {
    errorEl.textContent = 'Masukkan nominal alokasi dana yang valid.';
    errorEl.classList.remove('hidden');
    return;
  }

  if (currentAllocMode === 'add') {
    const available = getUnallocatedMoney();
    if (amt > available) {
      errorEl.textContent = 'Dana tidak mencukupi! Melebihi uang dingin yang tersedia.';
      errorEl.classList.remove('hidden');
      return;
    }
    cat.amount = (cat.budget || 0) + amt;
    cat.budget = cat.amount;
  } else {
    const spent = getCatSpent(cat.name);
    const maxWithdraw = Math.max(0, (cat.budget || 0) - spent);
    if (amt > maxWithdraw) {
      errorEl.textContent = `Maksimal yang bisa ditarik adalah sisa budget belum terpakai (${fmt(maxWithdraw)}).`;
      errorEl.classList.remove('hidden');
      return;
    }
    cat.amount = Math.max(spent, (cat.budget || 0) - amt);
    cat.budget = cat.amount;
  }

  const incomeCap = Math.max(state.onboarding.income || 0, getTotal('income'));
  const check = validateBudgetForSave(incomeCap, updatedCats);
  if (!check.valid) {
    errorEl.textContent = check.errors[0];
    errorEl.classList.remove('hidden');
    return;
  }

  btn.disabled = true;
  try {
    const saved = await persistBudgets({
      monthlyIncome: incomeCap,
      categories: check.evaluation.categories,
      expenseCategories: state.expenseCategories,
      incomeCategories: state.incomeCategories
    });
    hydrateStateFromServer(saved);
    closeModal('allocInputModal');
    renderDashboard();
  } catch (err) {
    errorEl.textContent = err.message || 'Gagal menyimpan perubahan alokasi.';
    errorEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
};

document.getElementById('btnCancelAllocInput').onclick = () => {
  closeModal('allocInputModal');
  setTimeout(() => {
    renderAllocationListModal();
    openModal('allocationModal');
  }, 200);
};
document.getElementById('allocCancel').onclick = () => closeModal('allocationModal');

/* =======================================================
   TRANSACTION FLOW (ENCRYPTED FIRESTORE PERSISTENCE)
   ======================================================= */
let currentTxTypeFlow = '';
let pendingIncomeTx = null;
const txAmountInput = document.getElementById('txAmount');
txAmountInput.addEventListener('input', () => {
  const v = txAmountInput.value.replace(/\D/g, '');
  txAmountInput.value = v ? 'Rp ' + parseInt(v, 10).toLocaleString('id-ID') : '';
});

function openCategorySelection(type) {
  const amt = parseRp(txAmountInput.value);
  if (!amt || amt <= 0) {
    document.getElementById('txWarning').textContent = 'Masukkan angka jumlah transaksi terlebih dahulu.';
    return;
  }
  document.getElementById('txWarning').textContent = '';
  currentTxTypeFlow = type;
  document.getElementById('txModalTitle').textContent = type === 'income' ? 'Kategori Pemasukan' : 'Kategori Pengeluaran';
  renderTxModalCategories();
  openModal('txCategoryModal');
}

function renderTxModalCategories() {
  const listContainer = document.getElementById('txModalCatList');
  const cats = currentTxTypeFlow === 'income' ? state.incomeCategories : state.expenseCategories;

  listContainer.innerHTML = cats.map((cat, idx) => `
    <div class="flex items-center justify-between p-3 mb-2 rounded-2xl" style="background:var(--bg);border:1.5px solid var(--border-subtle)">
      <div style="cursor:pointer; flex:1; font-weight:600;" onclick="selectTxCategory(${JSON.stringify(cat).replace(/"/g, '&quot;')})">
        ${escapeHtml(cat)}
      </div>
      <div class="flex gap-1">
        <button onclick="editTxPopupCat(${idx})" class="btn-icon" style="color:var(--muted)"><i data-lucide="edit-2" style="width:15px;height:15px"></i></button>
        <button onclick="deleteTxPopupCat(${idx})" class="btn-icon" style="color:var(--red)"><i data-lucide="trash" style="width:15px;height:15px"></i></button>
      </div>
    </div>
  `).join('');
  if (window.lucide) window.lucide.createIcons();
}

document.getElementById('btnTriggerIncome').onclick = () => openCategorySelection('income');
document.getElementById('btnTriggerExpense').onclick = () => openCategorySelection('expense');

document.getElementById('btnSaveNewTxCat').onclick = async () => {
  const nameInput = document.getElementById('newTxCatName');
  const name = nameInput.value.trim();
  if (!name) return;
  const list = currentTxTypeFlow === 'income' ? state.incomeCategories : state.expenseCategories;
  const existing = list.find((c) => c.toLowerCase() === name.toLowerCase());
  if (existing) {
    nameInput.value = '';
    if (currentTxTypeFlow === 'expense') window.selectTxCategory(existing);
    return;
  }

  if (currentTxTypeFlow === 'income') {
    state.incomeCategories.push(name);
    nameInput.value = '';
    renderTxModalCategories();
    if (state.onboarding?.categories) {
      try {
        await persistBudgets({
          monthlyIncome: state.onboarding.income,
          categories: state.onboarding.categories,
          expenseCategories: state.expenseCategories,
          incomeCategories: state.incomeCategories
        });
      } catch (_) {}
    }
  } else {
    closeModal('txCategoryModal');
    const budgetInputStr = prompt(`Masukkan nominal budget bulanan untuk kategori "${name}" (Opsional, kosongkan = Rp 0):`, '0');
    const budgetAmt = budgetInputStr ? parseRp(budgetInputStr) : 0;

    const nextCats = [
      ...(state.onboarding?.categories || []),
      { name, amount: budgetAmt, budget: budgetAmt, locked: false, priority: (state.onboarding?.categories?.length || 0) + 1 }
    ];
    const check = validateBudgetForSave(state.onboarding?.income || 0, nextCats);
    const categoriesToSave = check.valid ? check.evaluation.categories : [
      ...(state.onboarding?.categories || []),
      { name, amount: 0, budget: 0, percentage: 0, locked: false, priority: (state.onboarding?.categories?.length || 0) + 1 }
    ];

    state.expenseCategories.push(name);
    if (!check.valid) {
      document.getElementById('txWarning').textContent = `Kategori "${name}" ditambahkan dengan budget Rp 0 karena nominal sebelumnya melebihi kapasitas 100%. Atur di Kelola Budget.`;
    }

    try {
      const saved = await persistBudgets({
        monthlyIncome: state.onboarding?.income || 0,
        categories: categoriesToSave,
        expenseCategories: state.expenseCategories,
        incomeCategories: state.incomeCategories
      });
      hydrateStateFromServer(saved);
    } catch (err) {
      document.getElementById('txWarning').textContent = err.message;
    }

    nameInput.value = '';
    window.selectTxCategory(name);
  }
};

window.deleteTxPopupCat = async function (idx) {
  if (currentTxTypeFlow === 'income') {
    state.incomeCategories.splice(idx, 1);
  } else {
    const deletedName = state.expenseCategories[idx];
    state.expenseCategories.splice(idx, 1);
    if (state.onboarding?.categories) {
      const remaining = state.onboarding.categories.filter((c) => c.name !== deletedName);
      if (remaining.length) {
        try {
          const saved = await persistBudgets({
            monthlyIncome: state.onboarding.income,
            categories: remaining,
            expenseCategories: state.expenseCategories,
            incomeCategories: state.incomeCategories
          });
          hydrateStateFromServer(saved);
        } catch (err) {
          document.getElementById('txWarning').textContent = err.message;
        }
      }
    }
  }
  renderTxModalCategories();
  renderDashboard();
};

window.editTxPopupCat = async function (idx) {
  const cats = currentTxTypeFlow === 'income' ? state.incomeCategories : state.expenseCategories;
  const oldName = cats[idx];
  const newName = prompt('Ubah nama kategori:', oldName);
  if (!newName || !newName.trim()) return;
  const trimmed = newName.trim();
  if (cats.some((c, i) => i !== idx && c.toLowerCase() === trimmed.toLowerCase())) return;

  cats[idx] = trimmed;
  if (currentTxTypeFlow === 'expense' && state.onboarding?.categories) {
    const nextCats = state.onboarding.categories.map((c) => (c.name === oldName ? { ...c, name: trimmed } : c));
    try {
      const saved = await persistBudgets({
        monthlyIncome: state.onboarding.income,
        categories: nextCats,
        expenseCategories: state.expenseCategories,
        incomeCategories: state.incomeCategories,
        renamedCategories: [{ oldName, newName: trimmed }]
      });
      hydrateStateFromServer(saved);
    } catch (err) {
      document.getElementById('txWarning').textContent = err.message;
    }
  }
  renderTxModalCategories();
  renderDashboard();
};

window.selectTxCategory = async function (catName) {
  const amt = parseRp(txAmountInput.value);
  if (currentTxTypeFlow === 'expense' && amt > getBalance()) {
    document.getElementById('txWarning').textContent = 'Kapasitas uang tidak mencukupi!';
    closeModal('txCategoryModal');
    return;
  }

  const txObj = {
    type: currentTxTypeFlow,
    amount: amt,
    category: catName,
    date: new Date().toISOString()
  };

  closeModal('txCategoryModal');
  txAmountInput.value = '';

  if (currentTxTypeFlow === 'income') {
    pendingIncomeTx = txObj;
    setTimeout(() => openModal('incomeQuestionModal'), 200);
  } else {
    try {
      const res = await persistNewTransaction(txObj);
      hydrateStateFromServer(res.state);
      renderTxList();
      renderDashboard();
    } catch (err) {
      document.getElementById('txWarning').textContent = err.message || 'Gagal menyimpan transaksi.';
    }
  }
};

document.getElementById('btnIncomeNo').onclick = async () => {
  const txToSave = pendingIncomeTx;
  pendingIncomeTx = null;
  closeModal('incomeQuestionModal');
  if (txToSave) {
    try {
      const res = await persistNewTransaction(txToSave);
      hydrateStateFromServer(res.state);
      renderTxList();
      renderDashboard();
    } catch (err) {
      document.getElementById('txWarning').textContent = err.message || 'Gagal menyimpan pemasukan.';
    }
  }
};

document.getElementById('btnIncomeYes').onclick = () => {
  closeModal('incomeQuestionModal');
  setTimeout(() => openModal('incomeWarningModal'), 200);
};

document.getElementById('btnIncomeResetCancel').onclick = () => {
  closeModal('incomeWarningModal');
  pendingIncomeTx = null;
};

document.getElementById('btnIncomeResetConfirm').onclick = async () => {
  if (!pendingIncomeTx) return;
  const txToSave = pendingIncomeTx;
  pendingIncomeTx = null;
  const btn = document.getElementById('btnIncomeResetConfirm');
  btn.disabled = true;
  try {
    const saved = await persistMonthlyIncomeReset(txToSave);
    hydrateStateFromServer(saved);
    closeModal('incomeWarningModal');
    renderDashboard();
    renderTxList();
  } catch (err) {
    document.getElementById('txWarning').textContent = err.message || 'Gagal mereset bulan baru.';
    closeModal('incomeWarningModal');
  } finally {
    btn.disabled = false;
  }
};

document.getElementById('txCatCancel').onclick = () => closeModal('txCategoryModal');

function renderTxList() {
  const search = document.getElementById('txSearch').value.toLowerCase();
  const fType = document.getElementById('txFilterType').value;
  const list = state.transactions.filter((t) => {
    if (fType !== 'all' && t.type !== fType) return false;
    if (search && !String(t.category || '').toLowerCase().includes(search)) return false;
    return true;
  });

  const container = document.getElementById('txListContainer');
  if (!list.length) {
    container.innerHTML = '<p style="text-align:center;color:var(--muted);padding:2rem">Belum ada catatan transaksi.</p>';
    return;
  }

  container.innerHTML = list.map((t) => {
    const d = new Date(t.date);
    const ds = d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    const cls = t.type === 'income' ? 'color:var(--green)' : 'color:var(--red)';
    const prefix = t.type === 'income' ? '+' : '−';
    const safeIdArg = JSON.stringify(String(t.id)).replace(/"/g, '&quot;');
    return `<div class="card fade-in" style="margin-bottom:.65rem;padding:1rem">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div>
          <p class="num-display" style="font-weight:700;font-size:1.12rem;${cls}">${prefix} ${fmt(t.amount)}</p>
          <p style="font-size:.85rem;color:var(--muted);margin-top:.15rem">${escapeHtml(t.category)} • ${ds}</p>
        </div>
        <div style="display:flex;gap:.25rem">
          <button onclick="openEditTx(${safeIdArg})" class="btn-icon" style="color:var(--muted)"><i data-lucide="edit" style="width:16px;height:16px"></i></button>
          <button onclick="deleteTx(${safeIdArg})" class="btn-icon" style="color:var(--muted)"><i data-lucide="trash-2" style="width:16px;height:16px"></i></button>
        </div>
      </div>
    </div>`;
  }).join('');
  if (window.lucide) window.lucide.createIcons();
}

document.getElementById('txSearch').oninput = renderTxList;
document.getElementById('txFilterType').onchange = renderTxList;

window.deleteTx = async function (id) {
  try {
    const saved = await persistDeleteTransaction(id);
    hydrateStateFromServer(saved);
    renderTxList();
    renderDashboard();
  } catch (err) {
    document.getElementById('txWarning').textContent = err.message || 'Gagal menghapus transaksi.';
  }
};

let editingId = null;
window.openEditTx = function (id) {
  editingId = id;
  const tx = state.transactions.find((t) => String(t.id) === String(id));
  if (!tx) return;
  document.getElementById('editAmount').value = 'Rp ' + Number(tx.amount).toLocaleString('id-ID');
  const cats = tx.type === 'income' ? state.incomeCategories : state.expenseCategories;
  document.getElementById('editCategory').innerHTML = cats
    .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`)
    .join('');
  document.getElementById('editCategory').value = tx.category;
  openModal('editModal');
};

document.getElementById('editAmount').addEventListener('input', function () {
  const v = this.value.replace(/\D/g, '');
  this.value = v ? 'Rp ' + parseInt(v, 10).toLocaleString('id-ID') : '';
});

document.getElementById('editSave').onclick = async () => {
  const amt = parseRp(document.getElementById('editAmount').value);
  if (!amt || !editingId) return;
  const cat = document.getElementById('editCategory').value;
  try {
    const saved = await persistUpdatedTransaction(editingId, { amount: amt, category: cat });
    hydrateStateFromServer(saved);
    renderTxList();
    renderDashboard();
    closeModal('editModal');
  } catch (err) {
    document.getElementById('txWarning').textContent = err.message || 'Gagal memperbarui transaksi.';
  }
};
document.getElementById('editCancel').onclick = () => closeModal('editModal');

/* =======================================================
   GOALS FLOW (ENCRYPTED FIRESTORE PERSISTENCE)
   ======================================================= */
let activeGoalId = null;

function renderGoals() {
  const c = document.getElementById('goalsContainer');
  if (!state.goals.length) {
    c.innerHTML = '<p style="color:var(--muted);text-align:center;padding:2rem">Belum ada target tabungan.</p>';
    return;
  }
  c.innerHTML = state.goals.map((g) => {
    const pct = g.target > 0 ? Math.round((g.saved / g.target) * 100) : 0;
    const safeIdArg = JSON.stringify(String(g.id)).replace(/"/g, '&quot;');
    return `<div class="card card-interactive fade-in" style="margin-bottom:.85rem">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <span style="font-weight:700;font-size:1.08rem">${escapeHtml(g.name)}</span>
        <button onclick="deleteGoal(${safeIdArg})" class="btn-icon" style="color:var(--muted)"><i data-lucide="x" style="width:17px;height:17px"></i></button>
      </div>
      <p class="num-display" style="font-size:.9rem;color:var(--muted);margin-top:.2rem">${fmt(g.saved)} / ${fmt(g.target)} (${pct}%)</p>
      <div class="progress-bar"><div class="fill" style="width:${Math.min(pct, 100)}%;background:linear-gradient(90deg, var(--cyan), var(--yellow))"></div></div>
      <button class="btn btn-outline btn-sm" style="margin-top:.8rem" onclick="openAddFundPopup(${safeIdArg})">+ Tambah Dana</button>
    </div>`;
  }).join('');
  if (window.lucide) window.lucide.createIcons();
}

window.openAddFundPopup = function (goalId) {
  activeGoalId = goalId;
  document.getElementById('fundAmountInput').value = '';
  openModal('addFundModal');
};

document.getElementById('fundAmountInput').addEventListener('input', function () {
  const v = this.value.replace(/\D/g, '');
  this.value = v ? 'Rp ' + parseInt(v, 10).toLocaleString('id-ID') : '';
});

document.getElementById('btnSaveFund').onclick = async () => {
  const amt = parseRp(document.getElementById('fundAmountInput').value);
  if (amt <= 0 || !activeGoalId) return;
  try {
    const saved = await persistAddGoalFund(activeGoalId, amt);
    hydrateStateFromServer(saved);
    renderGoals();
    closeModal('addFundModal');
  } catch (err) {
    alert(err.message || 'Gagal menambah dana target.');
  }
};
document.getElementById('btnCancelFund').onclick = () => closeModal('addFundModal');

document.getElementById('btnAddGoal').onclick = () => openModal('goalModal');
document.getElementById('goalCancel').onclick = () => closeModal('goalModal');

document.getElementById('goalTarget').addEventListener('input', function () {
  const v = this.value.replace(/\D/g, '');
  this.value = v ? 'Rp ' + parseInt(v, 10).toLocaleString('id-ID') : '';
});
document.getElementById('goalSaved').addEventListener('input', function () {
  const v = this.value.replace(/\D/g, '');
  this.value = v ? 'Rp ' + parseInt(v, 10).toLocaleString('id-ID') : '';
});

document.getElementById('goalSave').onclick = async () => {
  const name = document.getElementById('goalName').value.trim();
  const target = parseRp(document.getElementById('goalTarget').value);
  const savedAmt = parseRp(document.getElementById('goalSaved').value);
  if (!name || !target) return;
  try {
    const saved = await persistNewGoal({ name, target, saved: savedAmt });
    hydrateStateFromServer(saved);
    renderGoals();
    document.getElementById('goalName').value = '';
    document.getElementById('goalTarget').value = '';
    document.getElementById('goalSaved').value = '';
    closeModal('goalModal');
  } catch (err) {
    alert(err.message || 'Gagal menyimpan target tabungan.');
  }
};

window.deleteGoal = async function (goalId) {
  try {
    const saved = await persistDeleteGoal(goalId);
    hydrateStateFromServer(saved);
    renderGoals();
  } catch (err) {
    alert(err.message || 'Gagal menghapus target.');
  }
};

/* =======================================================
   SETTINGS & DYNAMIC BUDGET MANAGEMENT MODAL
   ======================================================= */
let budgetTempCats = [];
let budgetModalExplanation = '';

function renderBudgetModalEditor() {
  const income = state.onboarding?.income || getTotal('income') || 0;
  renderDynamicBudgetEditor({
    income,
    categories: budgetTempCats,
    summaryContainerEl: document.getElementById('budgetAllocSummary'),
    listContainerEl: document.getElementById('budgetEditList'),
    explanation: budgetModalExplanation,
    onChange: (nextCats, explanation) => {
      budgetTempCats = nextCats.map((c, idx) => ({
        ...c,
        originalName: budgetTempCats[idx]?.originalName ?? c.originalName ?? null
      }));
      budgetModalExplanation = explanation || '';
      document.getElementById('budgetError').textContent = '';
      renderBudgetModalEditor();
    }
  });
}

document.getElementById('btnEditBudget').onclick = () => {
  if (!state.onboarding) return;
  budgetTempCats = (state.onboarding.categories || []).map((c) => ({ ...c, originalName: c.name }));
  budgetModalExplanation = '';
  document.getElementById('budgetError').textContent = '';
  setEditorExpandedIndex(document.getElementById('budgetEditList'), null);
  renderBudgetModalEditor();
  openModal('budgetModal');
};

document.getElementById('btnSettingsAddCat').onclick = () => {
  budgetTempCats.push({
    name: '',
    amount: 0,
    budget: 0,
    percentage: 0,
    locked: false,
    priority: budgetTempCats.length + 1,
    originalName: null
  });
  const listEl = document.getElementById('budgetEditList');
  setEditorExpandedIndex(listEl, budgetTempCats.length - 1);
  renderBudgetModalEditor();
  listEl?.querySelector(`.dyn-cat-card[data-idx="${budgetTempCats.length - 1}"] .cat-name`)?.focus();
};

document.getElementById('budgetSave').onclick = async () => {
  const errEl = document.getElementById('budgetError');
  const saveBtn = document.getElementById('budgetSave');
  errEl.textContent = '';

  const income = state.onboarding?.income || getTotal('income') || 0;
  const cleaned = budgetTempCats
    .map((c) => ({ ...c, name: String(c.name || '').trim() }))
    .filter((c) => c.name.length > 0);

  const check = validateBudgetForSave(income, cleaned);
  if (!check.valid) {
    errEl.textContent = check.errors[0];
    return;
  }

  const renamedCategories = cleaned
    .filter((c) => c.originalName && c.originalName !== c.name)
    .map((c) => ({ oldName: c.originalName, newName: c.name }));

  saveBtn.disabled = true;
  try {
    const saved = await persistBudgets({
      monthlyIncome: income,
      categories: check.evaluation.categories,
      expenseCategories: [...new Set(check.evaluation.categories.map((c) => c.name))],
      incomeCategories: state.incomeCategories,
      renamedCategories
    });
    hydrateStateFromServer(saved);
    renderDashboard();
    closeModal('budgetModal');
  } catch (err) {
    errEl.textContent = err.message || 'Gagal menyimpan kategori budget.';
  } finally {
    saveBtn.disabled = false;
  }
};

document.getElementById('budgetCancel').onclick = () => closeModal('budgetModal');

function renderSettingsProfile() {
  const p = state.userProfile;
  document.getElementById('settingsNameVal').textContent = p.name || 'Pengguna SavingPocket';
  document.getElementById('settingsEmailVal').textContent = p.email || '-';
  document.getElementById('settingsPhoneVal').textContent = p.phone || '-';

  const housingEl = document.getElementById('settingsHousingVal');
  if (housingEl) {
    const raw = state.onboarding?.raw;
    if (raw?.housing_type) {
      housingEl.textContent = raw.pays_rent
        ? `${raw.housing_type} (${fmt(raw.monthly_rent)}/bln)`
        : `${raw.housing_type} (Tanpa sewa)`;
    } else {
      housingEl.textContent = '-';
    }
  }

  const secEl = document.getElementById('settingsSecurityVal');
  if (secEl) {
    secEl.textContent = state.encryption?.configured
      ? `Firebase + AES-256-GCM (${state.encryption.activeKeyVersion})`
      : 'Firebase TLS + Rules';
  }

  const imgEl = document.getElementById('settingsAvatarImg');
  const iconEl = document.getElementById('settingsAvatarIcon');
  if (p.avatar) {
    imgEl.src = p.avatar;
    imgEl.style.display = 'block';
    iconEl.style.display = 'none';
  } else {
    imgEl.style.display = 'none';
    iconEl.style.display = 'block';
  }
}

const btnUploadAvatar = document.getElementById('btnUploadAvatar');
const avatarFileInput = document.getElementById('avatarFileInput');
if (btnUploadAvatar && avatarFileInput) {
  btnUploadAvatar.onclick = () => avatarFileInput.click();
  avatarFileInput.onchange = async () => {
    const file = avatarFileInput.files?.[0];
    if (!file || typeof window.spUploadAvatar !== 'function') return;
    btnUploadAvatar.disabled = true;
    btnUploadAvatar.textContent = 'Mengunggah...';
    try {
      const url = await window.spUploadAvatar(file);
      state.userProfile.avatar = url;
      renderSettingsProfile();
    } catch (err) {
      alert(err.message || 'Gagal mengunggah foto profil.');
    } finally {
      btnUploadAvatar.disabled = false;
      btnUploadAvatar.textContent = 'Ubah Foto';
      avatarFileInput.value = '';
    }
  };
}

document.getElementById('btnResetDataOnly').onclick = () => {
  const errEl = document.getElementById('resetDataError');
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
  openModal('resetDataModal');
  if (window.lucide) window.lucide.createIcons();
};

document.getElementById('btnCancelResetData').onclick = () => closeModal('resetDataModal');
document.getElementById('btnConfirmResetData').onclick = async () => {
  const confirmBtn = document.getElementById('btnConfirmResetData');
  const errEl = document.getElementById('resetDataError');
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
  confirmBtn.disabled = true;
  const origLabel = confirmBtn.textContent;
  confirmBtn.textContent = 'Mereset...';
  try {
    const cleared = await persistResetFinancialData();
    hydrateStateFromServer(cleared);
    renderChatHistory();
    closeModal('resetDataModal');
    initOnboarding();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || 'Gagal mereset data.';
      errEl.classList.remove('hidden');
    }
  } finally {
    confirmBtn.disabled = false;
    confirmBtn.textContent = origLabel;
  }
};

document.getElementById('btnReplayTutorial').onclick = () => startTutorial();

document.getElementById('btnLogout').onclick = () => {
  openModal('logoutModal');
  if (window.lucide) window.lucide.createIcons();
};
document.getElementById('btnCancelLogout').onclick = () => closeModal('logoutModal');
document.getElementById('btnConfirmLogout').onclick = async () => {
  const btn = document.getElementById('btnConfirmLogout');
  btn.disabled = true;
  const origLabel = btn.textContent;
  btn.textContent = 'Keluar...';
  try {
    closeModal('logoutModal');
    if (typeof window.spLogout === 'function') {
      await window.spLogout();
    } else {
      location.reload();
    }
  } finally {
    btn.disabled = false;
    btn.textContent = origLabel;
  }
};

document.getElementById('btnDeleteAccount').onclick = () => {
  const errEl = document.getElementById('deleteAccountError');
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
  openModal('deleteAccountModal');
  if (window.lucide) window.lucide.createIcons();
};
document.getElementById('btnCancelDeleteAccount').onclick = () => closeModal('deleteAccountModal');
document.getElementById('btnConfirmDeleteAccount').onclick = async () => {
  const btn = document.getElementById('btnConfirmDeleteAccount');
  const errEl = document.getElementById('deleteAccountError');
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
  btn.disabled = true;
  const origLabel = btn.textContent;
  btn.textContent = 'Menghapus...';
  try {
    await persistResetFinancialData();
    purgeLegacyLocalStorage();
    closeModal('deleteAccountModal');
    if (typeof window.spLogout === 'function') await window.spLogout();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || 'Gagal menghapus data akun.';
      errEl.classList.remove('hidden');
    }
  } finally {
    btn.disabled = false;
    btn.textContent = origLabel;
  }
};

/* =======================================================
   INTERACTIVE TUTORIAL TOUR (PRESERVED)
   ======================================================= */
const tutorialSteps = [
  { el: '#pageDashboard', title: 'Dashboard Utama', desc: 'Semua informasi penting keuangan kamu langsung terlihat di sini.' },
  { el: '#tourSaldo', title: 'Saldo Kamu', desc: 'Total kekayaan bersih / sisa uang kamu saat ini.' },
  { el: '#tourUangDingin', title: 'Uang Dingin', desc: 'Dana segar yang belum dialokasikan ke pos budget tertentu.' },
  { el: '#tourBudgetAman', title: 'Budget Aman', desc: 'Pantau batas pengeluaran tiap kategori agar tidak kebobolan.' },
  { el: '#tourDiagram', title: 'Diagram Pengeluaran', desc: 'Visualisasi porsi pengeluaran bulanan dalam bentuk donut chart.' },
  { el: '#navTransaction', title: 'Menu Transaksi', desc: 'Pindahkan ke halaman pencatatan transaksi masuk atau keluar.', action: () => { document.querySelector('[data-page="pageTransaction"]').click(); } },
  { el: '#tourInputNominal', title: 'Input Nominal', desc: 'Ketik jumlah uang transaksi yang ingin dicatat.' },
  { el: '#tourMinusBtn', title: 'Catat Pengeluaran', desc: 'Klik tombol minus untuk mencatat uang keluar.' },
  { el: '#tourPlusBtn', title: 'Pilih Kategori', desc: 'Tentukan kategori pengeluaran atau tambah kategori baru.' },
  { el: '#navGoals', title: 'Menu Target', desc: 'Beralih ke halaman impian dan target tabungan.', action: () => { document.querySelector('[data-page="pageGoals"]').click(); } },
  { el: '#tourIsiTargetBtn', title: 'Isi Target Tabungan', desc: 'Buat target finansial kamu seperti membeli laptop atau dana liburan. Tutorial selesai! 🎉' }
];

let currentTutorialIdx = 0;
let tutorialOverlayEl = null;

function startTutorial() {
  currentTutorialIdx = 0;
  document.querySelector('[data-page="pageDashboard"]').click();
  createTutorialOverlay();
  renderTutorialStep();
}

function createTutorialOverlay() {
  if (tutorialOverlayEl) tutorialOverlayEl.remove();
  tutorialOverlayEl = document.createElement('div');
  tutorialOverlayEl.className = 'tutorial-overlay';
  document.body.appendChild(tutorialOverlayEl);
}

function renderTutorialStep() {
  if (currentTutorialIdx >= tutorialSteps.length) { endTutorial(); return; }
  const step = tutorialSteps[currentTutorialIdx];
  if (step.action) step.action();

  document.querySelectorAll('.tutorial-highlight').forEach((el) => el.classList.remove('tutorial-highlight'));
  const targetEl = document.querySelector(step.el);
  if (targetEl) {
    targetEl.classList.add('tutorial-highlight');
    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  tutorialOverlayEl.innerHTML = `
    <div style="pointer-events: none"></div>
    <div class="tutorial-card">
      <h3 style="font-weight:700;font-size:1.25rem;margin-bottom:0.5rem">${step.title}</h3>
      <p style="color:var(--muted);font-size:0.95rem;margin-bottom:1.25rem">${step.desc}</p>
      <div style="display:flex;gap:.5rem">
        <button class="btn btn-outline btn-sm" style="flex:1" onclick="skipTutorial()">Skip Tutorial</button>
        <button class="btn btn-primary btn-sm" style="flex:1" onclick="nextTutorialStep()">${currentTutorialIdx === tutorialSteps.length - 1 ? 'Selesai' : 'Lanjut'}</button>
      </div>
    </div>
  `;
}

window.nextTutorialStep = function () { currentTutorialIdx += 1; renderTutorialStep(); };
window.skipTutorial = function () { endTutorial(); };

function endTutorial() {
  document.querySelectorAll('.tutorial-highlight').forEach((el) => el.classList.remove('tutorial-highlight'));
  if (tutorialOverlayEl) { tutorialOverlayEl.remove(); tutorialOverlayEl = null; }
}

/* =======================================================
   THEME & AUTH LIFECYCLE BRIDGES
   ======================================================= */
function applyTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : '';
  state.theme = dark ? 'dark' : 'light';
  try { localStorage.setItem(THEME_STORAGE_KEY, state.theme); } catch (_) {}
  const toggleBtn = document.getElementById('darkToggle');
  if (toggleBtn) {
    toggleBtn.innerHTML = `<i data-lucide="${dark ? 'sun' : 'moon'}" style="width:19px;height:19px"></i>`;
  }
  if (window.lucide) window.lucide.createIcons();
  if (state.onboarding) drawPieChart();
}
window.applyTheme = applyTheme;

document.getElementById('darkToggle').onclick = () => applyTheme(document.documentElement.dataset.theme !== 'dark');
if (state.theme === 'dark') applyTheme(true);

/**
 * Called by authController.js after Firebase Auth verifies the signed-in user.
 * Loads the user's UID-isolated encrypted financial state from Firestore and routes
 * cleanly to either Dashboard or Onboarding (never a blank screen).
 */
window.spOnAuthenticated = async function (firebaseUser) {
  purgeLegacyLocalStorage();
  state = createEmptyState();
  hydrateStateFromServer(null, firebaseUser);

  const serverData = await fetchFinancialBootstrap();
  hydrateStateFromServer(serverData, firebaseUser);
  renderSettingsProfile();
  renderChatHistory();

  if (state.onboarding) {
    showApp();
  } else {
    initOnboarding();
  }
};

window.spOnSignedOut = function () {
  purgeLegacyLocalStorage();
  state = createEmptyState();
  renderChatHistory();
};

export function initAppShell() {
  if (window.lucide) window.lucide.createIcons();
}
