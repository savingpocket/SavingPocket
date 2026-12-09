/**
 * Frontend Authenticated API Client for SavingPocket Encrypted Financial Backend
 *
 * Automatically attaches the signed-in user's Firebase ID Token as a Bearer header
 * and retries once with a force-refreshed token on HTTP 401.
 */

import { getFreshIdToken } from './authService.js';

async function authorizedFetch(url, options = {}, retried = false) {
  const token = await getFreshIdToken(retried);
  if (!token) {
    const err = new Error('Sesi login tidak ditemukan. Silakan masuk kembali.');
    err.status = 401;
    throw err;
  }

  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
    Authorization: `Bearer ${token}`
  };

  const response = await fetch(url, {
    ...options,
    headers,
    cache: 'no-store'
  });

  if (response.status === 401 && !retried) {
    return authorizedFetch(url, options, true);
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(payload.error || `Permintaan gagal (HTTP ${response.status}).`);
    err.status = response.status;
    err.code = payload.code || 'API_ERROR';
    err.details = payload.details;
    throw err;
  }
  return payload;
}

export async function fetchFinancialBootstrap() {
  return authorizedFetch('/api/finance/bootstrap', { method: 'GET' });
}

export async function persistOnboarding(payload) {
  return authorizedFetch('/api/finance/onboarding', {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export async function persistBudgets(payload) {
  return authorizedFetch('/api/finance/budgets', {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export async function persistNewTransaction(payload) {
  return authorizedFetch('/api/finance/transactions', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function persistUpdatedTransaction(txId, payload) {
  return authorizedFetch(`/api/finance/transactions/${encodeURIComponent(txId)}`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export async function persistDeleteTransaction(txId) {
  return authorizedFetch(`/api/finance/transactions/${encodeURIComponent(txId)}`, {
    method: 'DELETE'
  });
}

export async function persistMonthlyIncomeReset(payload) {
  return authorizedFetch('/api/finance/transactions/monthly-reset', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function persistNewGoal(payload) {
  return authorizedFetch('/api/finance/goals', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function persistAddGoalFund(goalId, addAmount) {
  return authorizedFetch(`/api/finance/goals/${encodeURIComponent(goalId)}/fund`, {
    method: 'POST',
    body: JSON.stringify({ addAmount })
  });
}

export async function persistDeleteGoal(goalId) {
  return authorizedFetch(`/api/finance/goals/${encodeURIComponent(goalId)}`, {
    method: 'DELETE'
  });
}

export async function persistResetFinancialData() {
  return authorizedFetch('/api/finance/reset', {
    method: 'POST',
    body: JSON.stringify({})
  });
}

export async function sendPersonalizedAiChat(userPrompt) {
  return authorizedFetch('/api/ai/chat', {
    method: 'POST',
    body: JSON.stringify({ userPrompt })
  });
}

export async function fetchAiChatHistory() {
  return authorizedFetch('/api/ai/history', { method: 'GET' });
}
