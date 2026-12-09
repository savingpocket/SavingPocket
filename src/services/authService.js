import {
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  onAuthStateChanged,
  reload
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import { getFirebaseAuth } from '../firebase/config.js';
import { createOrUpdateUserProfile } from './profileService.js';

const GOOGLE_REDIRECT_PENDING_KEY = 'sp_google_redirect_pending';
const GOOGLE_REMEMBER_KEY = 'sp_google_remember_me';

let recaptchaVerifier = null;
let googleSignInInFlight = false;

function requireAuth() {
  const auth = getFirebaseAuth();
  if (!auth) {
    throw new Error('Firebase belum dikonfigurasi. Lengkapi file .env terlebih dahulu.');
  }
  return auth;
}

export function isMobileDevice() {
  const ua = navigator.userAgent || '';
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
}

export function isInAppWebView() {
  const ua = navigator.userAgent || '';
  return /FBAN|FBAV|Instagram|Line\/|TikTok|wv\)|WebView/i.test(ua);
}

export function hasPendingGoogleRedirect() {
  try {
    return sessionStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY) === '1';
  } catch (_) {
    return false;
  }
}

function setPendingGoogleRedirect(pending, rememberMe = true) {
  try {
    if (pending) {
      sessionStorage.setItem(GOOGLE_REDIRECT_PENDING_KEY, '1');
      sessionStorage.setItem(GOOGLE_REMEMBER_KEY, rememberMe ? '1' : '0');
    } else {
      sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
      sessionStorage.removeItem(GOOGLE_REMEMBER_KEY);
    }
  } catch (_) {
    // Ignore storage access errors in restricted private browsing modes
  }
}

function buildGoogleProvider() {
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  provider.setCustomParameters({
    prompt: 'select_account'
  });
  return provider;
}

async function syncUserProfileSafely(user, extraData = {}) {
  if (!user?.uid) return null;
  try {
    return await createOrUpdateUserProfile(user, extraData);
  } catch (err) {
    // Do not break verified auth session if Firestore profile sync hits a transient error
    console.warn('[SavingPocket Auth] Sinkronisasi profil Firestore tertunda:', err?.code || err?.message);
    return null;
  }
}

export async function setAuthPersistence(rememberMe = true) {
  const auth = requireAuth();
  const persistence = rememberMe ? browserLocalPersistence : browserSessionPersistence;
  await setPersistence(auth, persistence);
}

export async function registerWithEmail({ fullName, email, password }) {
  const auth = requireAuth();
  await setAuthPersistence(true);
  const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (!credential?.user?.uid) {
    throw new Error('Registrasi tidak mengembalikan sesi pengguna yang valid.');
  }
  await updateProfile(credential.user, { displayName: fullName.trim() });
  await sendEmailVerification(credential.user);
  await syncUserProfileSafely(credential.user, { fullName: fullName.trim() });
  return credential.user;
}

export async function loginWithEmail({ email, password, rememberMe = true }) {
  const auth = requireAuth();
  await setAuthPersistence(rememberMe);
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  if (!credential?.user?.uid) {
    throw new Error('Autentikasi email gagal diverifikasi.');
  }
  await syncUserProfileSafely(credential.user);
  return credential.user;
}

/**
 * Handles Google Sign-In cleanly across desktop, mobile browsers, and in-app webviews.
 * Verifies the returned Firebase User object explicitly before claiming success.
 */
export async function loginWithGoogle({ rememberMe = true, forceRedirect = false } = {}) {
  if (googleSignInInFlight) {
    return { user: null, redirected: false, inFlight: true };
  }

  googleSignInInFlight = true;
  try {
    const auth = requireAuth();
    await setAuthPersistence(rememberMe);
    const provider = buildGoogleProvider();

    const shouldUseRedirectDirectly = forceRedirect || isInAppWebView();
    if (shouldUseRedirectDirectly) {
      setPendingGoogleRedirect(true, rememberMe);
      await signInWithRedirect(auth, provider);
      return { user: null, redirected: true };
    }

    try {
      const result = await signInWithPopup(auth, provider);
      if (!result?.user?.uid) {
        throw new Error('Login Google tidak mengembalikan akun terverifikasi.');
      }
      await syncUserProfileSafely(result.user);
      return { user: result.user, redirected: false };
    } catch (error) {
      const code = error?.code || '';
      const shouldFallbackToRedirect =
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment' ||
        (isMobileDevice() && code === 'auth/cancelled-popup-request');

      if (shouldFallbackToRedirect) {
        setPendingGoogleRedirect(true, rememberMe);
        await signInWithRedirect(auth, provider);
        return { user: null, redirected: true };
      }
      throw error;
    }
  } finally {
    googleSignInInFlight = false;
  }
}

/**
 * Resolves any pending Google OAuth redirect result BEFORE onAuthStateChanged routes the UI.
 */
export async function handleGoogleRedirectResult() {
  const auth = getFirebaseAuth();
  if (!auth) {
    setPendingGoogleRedirect(false);
    return { user: null, fromRedirect: false };
  }

  const wasPending = hasPendingGoogleRedirect();
  try {
    const result = await getRedirectResult(auth);
    if (result?.user?.uid) {
      await syncUserProfileSafely(result.user);
      return { user: result.user, fromRedirect: true };
    }
    return { user: null, fromRedirect: wasPending };
  } finally {
    setPendingGoogleRedirect(false);
  }
}

export async function ensureSignedInUserProfile(user) {
  if (!user?.uid) return null;
  return syncUserProfileSafely(user);
}

export async function getFreshIdToken(forceRefresh = false) {
  const auth = getFirebaseAuth();
  if (!auth?.currentUser) return null;
  return auth.currentUser.getIdToken(forceRefresh);
}

export function initRecaptcha(containerId = 'recaptcha-container') {
  const auth = requireAuth();
  clearRecaptcha();
  recaptchaVerifier = new RecaptchaVerifier(auth, containerId, {
    size: 'normal',
    callback: () => {},
    'expired-callback': () => {
      clearRecaptcha();
    }
  });
  return recaptchaVerifier;
}

export function clearRecaptcha() {
  if (recaptchaVerifier) {
    try {
      recaptchaVerifier.clear();
    } catch (_) {
      // Ignore cleanup errors if DOM element was already removed
    }
    recaptchaVerifier = null;
  }
}

export async function sendPhoneOTP(phoneNumber, containerId = 'recaptcha-container') {
  const auth = requireAuth();
  await setAuthPersistence(true);
  const verifier = recaptchaVerifier || initRecaptcha(containerId);
  return signInWithPhoneNumber(auth, phoneNumber, verifier);
}

export async function verifyPhoneOTP(confirmationResult, otpCode) {
  if (!confirmationResult) {
    throw new Error('Sesi OTP tidak ditemukan. Silakan kirim ulang kode.');
  }
  const result = await confirmationResult.confirm(otpCode.trim());
  if (!result?.user?.uid) {
    throw new Error('Verifikasi OTP tidak mengembalikan sesi pengguna yang valid.');
  }
  await syncUserProfileSafely(result.user);
  clearRecaptcha();
  return result.user;
}

export async function resetPassword(email) {
  const auth = requireAuth();
  await sendPasswordResetEmail(auth, email.trim());
}

export async function resendVerificationEmail() {
  const auth = requireAuth();
  if (!auth.currentUser) {
    throw new Error('Tidak ada pengguna yang sedang masuk.');
  }
  await sendEmailVerification(auth.currentUser);
}

export async function refreshUserVerification() {
  const auth = requireAuth();
  if (!auth.currentUser) return false;
  await reload(auth.currentUser);
  if (auth.currentUser.emailVerified) {
    await syncUserProfileSafely(auth.currentUser);
  }
  return Boolean(auth.currentUser.emailVerified);
}

export async function logoutUser() {
  const auth = getFirebaseAuth();
  setPendingGoogleRedirect(false);
  clearRecaptcha();
  if (!auth) return;
  await signOut(auth);
}

export function subscribeToAuthChanges(callback) {
  const auth = getFirebaseAuth();
  if (!auth) return () => {};
  return onAuthStateChanged(auth, callback);
}
