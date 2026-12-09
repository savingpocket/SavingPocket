import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import {
  ref,
  uploadBytesResumable,
  getDownloadURL
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js';
import { updateProfile } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import { getFirebaseAuth, getFirebaseDb, getFirebaseStorage } from '../firebase/config.js';

const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MB
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/**
 * Create or merge-update user profile in Firestore `users/{uid}`.
 * Prevents duplicate profiles and preserves existing fields.
 */
export async function createOrUpdateUserProfile(user, extraData = {}) {
  const db = getFirebaseDb();
  if (!db || !user?.uid) return null;

  const userRef = doc(db, 'users', user.uid);
  const snapshot = await getDoc(userRef);

  const providerId = user.providerData?.[0]?.providerId || 'password';
  const currentTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';

  if (!snapshot.exists()) {
    const newProfile = {
      uid: user.uid,
      fullName: extraData.fullName || user.displayName || 'Pengguna SavingPocket',
      email: user.email || null,
      phoneNumber: user.phoneNumber || null,
      photoURL: user.photoURL || null,
      provider: providerId,
      role: 'user',
      emailVerified: Boolean(user.emailVerified),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastLoginAt: serverTimestamp(),
      preferences: {
        theme: currentTheme || 'system',
        currency: 'IDR'
      }
    };
    await setDoc(userRef, newProfile, { merge: true });
    return newProfile;
  }

  const existing = snapshot.data();
  const updates = {
    emailVerified: Boolean(user.emailVerified),
    updatedAt: serverTimestamp(),
    lastLoginAt: serverTimestamp()
  };

  if (!existing.fullName && (extraData.fullName || user.displayName)) {
    updates.fullName = extraData.fullName || user.displayName;
  }
  if (!existing.email && user.email) {
    updates.email = user.email;
  }
  if (!existing.phoneNumber && user.phoneNumber) {
    updates.phoneNumber = user.phoneNumber;
  }
  if (!existing.photoURL && user.photoURL) {
    updates.photoURL = user.photoURL;
  }

  await setDoc(userRef, updates, { merge: true });
  return { ...existing, ...updates };
}

export async function getUserProfile(uid) {
  const db = getFirebaseDb();
  if (!db || !uid) return null;
  const snapshot = await getDoc(doc(db, 'users', uid));
  return snapshot.exists() ? snapshot.data() : null;
}

export async function updateUserPreferences(uid, preferences) {
  const db = getFirebaseDb();
  if (!db || !uid) return;
  await setDoc(
    doc(db, 'users', uid),
    { preferences, updatedAt: serverTimestamp() },
    { merge: true }
  );
}

/**
 * Upload profile picture to Firebase Storage at `users/{uid}/profile/{filename}`.
 * Validates file type and size before uploading.
 */
export function uploadProfilePicture(uid, file, onProgress) {
  return new Promise((resolve, reject) => {
    const storage = getFirebaseStorage();
    const auth = getFirebaseAuth();
    const db = getFirebaseDb();

    if (!storage || !uid) {
      reject(new Error('Firebase Storage belum siap.'));
      return;
    }

    if (!file || !ALLOWED_IMAGE_TYPES.includes(file.type)) {
      reject(new Error('Format gambar harus JPG, PNG, WebP, atau GIF.'));
      return;
    }

    if (file.size > MAX_AVATAR_BYTES) {
      reject(new Error('Ukuran gambar maksimal 2 MB.'));
      return;
    }

    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `users/${uid}/profile/${Date.now()}_${safeName}`;
    const storageRef = ref(storage, storagePath);
    const uploadTask = uploadBytesResumable(storageRef, file, {
      contentType: file.type
    });

    uploadTask.on(
      'state_changed',
      (snapshot) => {
        if (onProgress && snapshot.totalBytes > 0) {
          const percent = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100);
          onProgress(percent);
        }
      },
      (error) => reject(error),
      async () => {
        try {
          const downloadURL = await getDownloadURL(uploadTask.snapshot.ref);
          if (auth?.currentUser) {
            await updateProfile(auth.currentUser, { photoURL: downloadURL });
          }
          if (db) {
            await setDoc(
              doc(db, 'users', uid),
              { photoURL: downloadURL, updatedAt: serverTimestamp() },
              { merge: true }
            );
          }
          resolve(downloadURL);
        } catch (err) {
          reject(err);
        }
      }
    );
  });
}
