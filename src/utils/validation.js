/**
 * Validation & Indonesian Error Translation Utilities for SavingPocket Auth
 */

export function validateEmail(email) {
  if (!email || !email.trim()) return 'Email wajib diisi.';
  const regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!regex.test(email.trim())) return 'Format email tidak valid.';
  return '';
}

export function validateFullName(name) {
  if (!name || !name.trim()) return 'Nama lengkap wajib diisi.';
  if (name.trim().length < 2) return 'Nama lengkap minimal 2 karakter.';
  return '';
}

export function evaluatePasswordStrength(password) {
  if (!password) {
    return { score: 0, label: 'Belum diisi', color: 'var(--muted)', percent: 0 };
  }
  let score = 0;
  if (password.length >= 8) score++;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
  if (/\d/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;

  if (password.length < 6) {
    return { score: 1, label: 'Terlalu pendek (min. 6 karakter)', color: 'var(--red)', percent: 25 };
  }
  if (score <= 1) {
    return { score: 1, label: 'Lemah', color: 'var(--red)', percent: 33 };
  }
  if (score === 2 || score === 3) {
    return { score: 2, label: 'Cukup Kuat', color: 'var(--yellow-dark)', percent: 66 };
  }
  return { score: 3, label: 'Sangat Kuat', color: 'var(--green)', percent: 100 };
}

export function validatePassword(password) {
  if (!password) return 'Kata sandi wajib diisi.';
  if (password.length < 6) return 'Kata sandi minimal 6 karakter.';
  return '';
}

export function validateConfirmPassword(password, confirmPassword) {
  if (!confirmPassword) return 'Konfirmasi kata sandi wajib diisi.';
  if (password !== confirmPassword) return 'Konfirmasi kata sandi tidak cocok.';
  return '';
}

export function formatPhoneNumber(countryCode, rawNumber) {
  let cleaned = (rawNumber || '').replace(/[^\d]/g, '');
  if (cleaned.startsWith('0')) {
    cleaned = cleaned.substring(1);
  }
  return `${countryCode}${cleaned}`;
}

export function validatePhoneNumber(countryCode, rawNumber) {
  const cleaned = (rawNumber || '').replace(/[^\d]/g, '');
  if (!cleaned) return 'Nomor HP wajib diisi.';
  if (cleaned.length < 8 || cleaned.length > 15) {
    return 'Nomor HP harus terdiri dari 8–15 digit.';
  }
  return '';
}

export function escapeAuthHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

/**
 * Translate Firebase Auth, Firestore, and Storage errors into friendly Indonesian messages.
 */
export function getIndonesianAuthError(error) {
  const code = error?.code || '';
  const map = {
    'auth/invalid-email': 'Format alamat email tidak valid.',
    'auth/user-disabled': 'Akun ini telah dinonaktifkan. Hubungi dukungan SavingPocket.',
    'auth/user-not-found': 'Akun dengan email tersebut tidak ditemukan.',
    'auth/wrong-password': 'Kata sandi yang kamu masukkan salah.',
    'auth/invalid-credential': 'Email atau kata sandi tidak sesuai. Periksa kembali ya.',
    'auth/email-already-in-use': 'Email ini sudah terdaftar. Silakan masuk atau gunakan email lain.',
    'auth/weak-password': 'Kata sandi terlalu lemah. Gunakan minimal 6 karakter dengan kombinasi huruf dan angka.',
    'auth/too-many-requests': 'Terlalu banyak percobaan gagal. Tunggu beberapa saat sebelum mencoba lagi.',
    'auth/network-request-failed': 'Koneksi internet bermasalah. Periksa jaringan kamu dan coba lagi.',
    'auth/popup-blocked': 'Popup login diblokir browser. Mengalihkan atau izinkan popup untuk melanjutkan.',
    'auth/popup-closed-by-user': 'Login dibatalkan karena jendela Google ditutup sebelum selesai.',
    'auth/cancelled-popup-request': 'Permintaan login sebelumnya dibatalkan. Silakan coba lagi.',
    'auth/unauthorized-domain': 'Domain ini belum diizinkan di Firebase Authentication. Tambahkan domain ini di Firebase Console → Authentication → Settings → Authorized domains.',
    'auth/operation-not-allowed': 'Metode login ini belum diaktifkan di Firebase Console.',
    'auth/operation-not-supported-in-this-environment': 'Browser ini tidak mendukung popup login. Mencoba metode redirect...',
    'auth/web-storage-unsupported': 'Browser memblokir penyimpanan sesi/cookie pihak ketiga. Aktifkan cookie atau gunakan browser standar.',
    'auth/internal-error': 'Terjadi kendala internal autentikasi. Pastikan konfigurasi Google Sign-In & domain di Firebase Console sudah benar.',
    'auth/account-exists-with-different-credential': 'Email ini sudah terhubung dengan metode login lain.',
    'auth/invalid-verification-code': 'Kode OTP tidak valid. Periksa kembali 6 digit kode SMS kamu.',
    'auth/code-expired': 'Kode OTP sudah kedaluwarsa. Silakan kirim ulang kode baru.',
    'auth/invalid-phone-number': 'Nomor telepon tidak valid. Pastikan kode negara dan nomor sudah benar.',
    'auth/quota-exceeded': 'Kuota pengiriman SMS sementara penuh. Coba lagi nanti.',
    'auth/captcha-check-failed': 'Verifikasi reCAPTCHA gagal. Muat ulang dan coba lagi.',
    'auth/missing-verification-code': 'Masukkan 6 digit kode OTP terlebih dahulu.',
    'auth/requires-recent-login': 'Demi keamanan, silakan login ulang sebelum melakukan perubahan ini.',
    'auth/user-token-expired': 'Sesi login kamu sudah kedaluwarsa. Silakan masuk kembali.',
    'permission-denied': 'Akses ditolak oleh aturan keamanan database.',
    'storage/unauthorized': 'Kamu tidak memiliki izin untuk mengunggah file ini.',
    'storage/canceled': 'Unggahan foto profil dibatalkan.',
    'storage/quota-exceeded': 'Kapasitas penyimpanan penuh.'
  };

  if (map[code]) return map[code];
  if (error?.message && !error.message.includes('Firebase:')) {
    return error.message;
  }
  return 'Terjadi kesalahan saat memproses autentikasi. Silakan coba lagi.';
}
