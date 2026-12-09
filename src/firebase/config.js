import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import { getStorage } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js';

let firebaseApp = null;
let firebaseAuth = null;
let firebaseDb = null;
let firebaseStorage = null;
let configLoaded = false;
let isConfigured = false;
let initPromise = null;

/**
 * Initialize Firebase using environment-backed config from /api/firebase-config.
 * Prevents duplicate initialization across modules.
 */
export async function initFirebase() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const response = await fetch('/api/firebase-config', { cache: 'no-store' });
      if (!response.ok) {
        throw new Error('Gagal memuat konfigurasi Firebase dari server.');
      }
      const { configured, config } = await response.json();
      configLoaded = true;
      isConfigured = Boolean(configured);

      if (!isConfigured) {
        return { configured: false, app: null, auth: null, db: null, storage: null };
      }

      firebaseApp = getApps().length ? getApp() : initializeApp(config);
      firebaseAuth = getAuth(firebaseApp);
      firebaseAuth.languageCode = 'id';
      firebaseDb = getFirestore(firebaseApp);
      firebaseStorage = getStorage(firebaseApp);

      return {
        configured: true,
        app: firebaseApp,
        auth: firebaseAuth,
        db: firebaseDb,
        storage: firebaseStorage
      };
    } catch (error) {
      configLoaded = true;
      isConfigured = false;
      console.error('Firebase initialization error:', error);
      return { configured: false, error, app: null, auth: null, db: null, storage: null };
    }
  })();

  return initPromise;
}

export function getFirebaseAuth() {
  return firebaseAuth;
}

export function getFirebaseDb() {
  return firebaseDb;
}

export function getFirebaseStorage() {
  return firebaseStorage;
}

export function isFirebaseConfigured() {
  return configLoaded && isConfigured;
}
