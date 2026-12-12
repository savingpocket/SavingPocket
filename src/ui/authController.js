import { initFirebase, isFirebaseConfigured } from '../firebase/config.js';
import {
  registerWithEmail,
  loginWithEmail,
  loginWithGoogle,
  handleGoogleRedirectResult,
  hasPendingGoogleRedirect,
  ensureSignedInUserProfile,
  getFreshIdToken,
  initRecaptcha,
  clearRecaptcha,
  sendPhoneOTP,
  verifyPhoneOTP,
  resetPassword,
  resendVerificationEmail,
  refreshUserVerification,
  logoutUser,
  subscribeToAuthChanges
} from '../services/authService.js';
import { uploadProfilePicture } from '../services/profileService.js';
import {
  validateEmail,
  validateFullName,
  evaluatePasswordStrength,
  validatePassword,
  validateConfirmPassword,
  formatPhoneNumber,
  validatePhoneNumber,
  escapeAuthHtml,
  getIndonesianAuthError
} from '../utils/validation.js';

let currentView = 'login'; // 'login' | 'register' | 'forgot' | 'phone' | 'verify-email'
let confirmationResult = null;
let otpCooldownTimer = null;
let otpCooldownSeconds = 0;
let currentAuthUser = null;
let activeHydratedUid = null;
let authSessionVersion = 0;

function getEls() {
  return {
    loading: document.getElementById('authLoadingScreen'),
    loadingText: document.getElementById('authLoadingText'),
    authScreen: document.getElementById('authScreen'),
    mainApp: document.getElementById('mainApp'),
    onboardingScreen: document.getElementById('onboardingScreen')
  };
}

function showLoading(show, message) {
  const { loading, loadingText } = getEls();
  if (!loading) return;
  if (message && loadingText) {
    loadingText.textContent = message;
  }
  loading.classList.toggle('hidden', !show);
}

function showAuthScreen() {
  const { authScreen, mainApp, onboardingScreen } = getEls();
  if (authScreen) authScreen.classList.remove('hidden');
  if (mainApp) mainApp.classList.add('hidden');
  if (onboardingScreen) onboardingScreen.classList.add('hidden');
}

/**
 * Transitions cleanly from auth screen to the authenticated user's onboarding or dashboard.
 * Prevents blank screens by guaranteeing either #onboardingScreen or #mainApp is visible.
 */
async function showProtectedApp(user, sessionVersion) {
  const { authScreen, mainApp, onboardingScreen } = getEls();
  if (!user?.uid) {
    showLoading(false);
    showAuthScreen();
    renderAuthView();
    return;
  }

  // Avoid re-running full bootstrap if already hydrated for this exact UID
  if (activeHydratedUid === user.uid) {
    if (authScreen) authScreen.classList.add('hidden');
    showLoading(false);
    const hasVisibleScreen =
      (mainApp && !mainApp.classList.contains('hidden')) ||
      (onboardingScreen && !onboardingScreen.classList.contains('hidden'));
    if (!hasVisibleScreen && typeof window.spOnAuthenticated === 'function') {
      await window.spOnAuthenticated(user);
    }
    return;
  }

  showLoading(true, 'Memuat data keuangan terenkripsi...');
  try {
    await ensureSignedInUserProfile(user);

    // Abort if another auth transition superseded this one
    if (sessionVersion !== authSessionVersion) return;

    if (authScreen) authScreen.classList.add('hidden');

    if (typeof window.spOnAuthenticated === 'function') {
      await window.spOnAuthenticated(user);
    }

    if (sessionVersion !== authSessionVersion) return;

    activeHydratedUid = user.uid;

    // Hard safeguard against blank screen: ensure at least one protected container is visible
    const isMainVisible = mainApp && !mainApp.classList.contains('hidden');
    const isOnboardingVisible = onboardingScreen && !onboardingScreen.classList.contains('hidden');
    if (!isMainVisible && !isOnboardingVisible) {
      if (onboardingScreen) onboardingScreen.classList.remove('hidden');
      else if (mainApp) mainApp.classList.remove('hidden');
    }
  } catch (err) {
    console.error('[SavingPocket Auth] Gagal masuk ke aplikasi:', err);
    activeHydratedUid = null;
    showAuthScreen();
    renderAuthView();
    setAlert('error', getIndonesianAuthError(err) || 'Gagal memuat sesi aplikasi. Silakan coba lagi.');
  } finally {
    if (sessionVersion === authSessionVersion) {
      showLoading(false);
    }
  }
}

function setAlert(type, message) {
  const errEl = document.getElementById('authErrorBox');
  const okEl = document.getElementById('authSuccessBox');
  if (errEl) {
    errEl.classList.remove('show');
    errEl.textContent = '';
  }
  if (okEl) {
    okEl.classList.remove('show');
    okEl.textContent = '';
  }
  if (!message) return;

  const target = type === 'success' ? okEl : errEl;
  if (target) {
    target.textContent = message;
    target.classList.add('show');
  }
}

function setButtonLoading(btn, loading, defaultHtml) {
  if (!btn) return;
  btn.disabled = loading;
  btn.innerHTML = loading
    ? `<span class="sp-spinner" style="width:18px;height:18px;border-width:2.5px"></span> Memproses...`
    : defaultHtml;
}

function togglePasswordVisibility(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const isPassword = input.type === 'password';
  input.type = isPassword ? 'text' : 'password';
  btn.setAttribute('aria-label', isPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi');
  btn.innerHTML = isPassword
    ? `<i data-lucide="eye-off" style="width:18px;height:18px"></i>`
    : `<i data-lucide="eye" style="width:18px;height:18px"></i>`;
  if (window.lucide) window.lucide.createIcons();
}

function renderGoogleIcon() {
  return `
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"/>
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"/>
      <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"/>
      <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"/>
    </svg>
  `;
}

function renderAuthView() {
  const container = document.getElementById('authFormContainer');
  if (!container) return;

  clearRecaptcha();

  const configWarning = !isFirebaseConfigured()
    ? `<div class="sp-alert sp-alert-warn show" role="status">
         <span><strong>Konfigurasi Firebase belum lengkap:</strong> Lengkapi variabel <code>VITE_FIREBASE_*</code> di file <code>.env</code> untuk mengaktifkan login & registrasi.</span>
       </div>`
    : '';

  if (currentView === 'login') {
    container.innerHTML = `
      <h2 class="sp-auth-title">Selamat Datang Kembali</h2>
      <p class="sp-auth-subtitle">Masuk ke akun SavingPocket kamu untuk lanjut menabung.</p>
      ${configWarning}
      <div id="authErrorBox" class="sp-alert sp-alert-error" role="alert"></div>
      <div id="authSuccessBox" class="sp-alert sp-alert-success" role="status"></div>

      <form id="loginForm" novalidate>
        <div class="sp-field">
          <label class="sp-label" for="loginEmail">Email</label>
          <input class="sp-input" id="loginEmail" type="email" autocomplete="email" placeholder="nama@email.com" required />
          <div class="sp-field-error" id="loginEmailErr"></div>
        </div>

        <div class="sp-field">
          <label class="sp-label" for="loginPassword">Kata Sandi</label>
          <div class="sp-input-wrap">
            <input class="sp-input has-toggle" id="loginPassword" type="password" autocomplete="current-password" placeholder="Masukkan kata sandi" required />
            <button type="button" class="sp-eye-btn" data-toggle-pw="loginPassword" aria-label="Tampilkan kata sandi">
              <i data-lucide="eye" style="width:18px;height:18px"></i>
            </button>
          </div>
          <div class="sp-field-error" id="loginPasswordErr"></div>
        </div>

        <div class="sp-row-between">
          <label class="sp-checkbox">
            <input type="checkbox" id="rememberMeCheck" checked />
            <span>Ingat saya</span>
          </label>
          <button type="button" class="sp-link-btn" data-nav="forgot">Lupa kata sandi?</button>
        </div>

        <button type="submit" class="sp-btn sp-btn-primary" id="btnLoginSubmit">Masuk</button>
      </form>

      <div class="sp-divider">atau lanjutkan dengan</div>

      <div class="sp-social-stack">
        <button type="button" class="sp-btn sp-btn-outline" id="btnGoogleAuth">
          ${renderGoogleIcon()}
          <span>Lanjutkan dengan Google</span>
        </button>
        <button type="button" class="sp-btn sp-btn-outline" data-nav="phone">
          <i data-lucide="smartphone" style="width:18px;height:18px"></i>
          <span>Lanjutkan dengan Nomor HP</span>
        </button>
      </div>

      <div class="sp-auth-footer">
        Belum punya akun? <button type="button" class="sp-link-btn" data-nav="register">Daftar sekarang</button>
      </div>
    `;
  } else if (currentView === 'register') {
    container.innerHTML = `
      <h2 class="sp-auth-title">Buat Akun SavingPocket</h2>
      <p class="sp-auth-subtitle">Mulai langkah kecil menuju tujuan finansialmu.</p>
      ${configWarning}
      <div id="authErrorBox" class="sp-alert sp-alert-error" role="alert"></div>
      <div id="authSuccessBox" class="sp-alert sp-alert-success" role="status"></div>

      <form id="registerForm" novalidate>
        <div class="sp-field">
          <label class="sp-label" for="regFullName">Nama Lengkap</label>
          <input class="sp-input" id="regFullName" type="text" autocomplete="name" placeholder="Contoh: Nadia Putri" required />
          <div class="sp-field-error" id="regNameErr"></div>
        </div>

        <div class="sp-field">
          <label class="sp-label" for="regEmail">Email</label>
          <input class="sp-input" id="regEmail" type="email" autocomplete="email" placeholder="nama@email.com" required />
          <div class="sp-field-error" id="regEmailErr"></div>
        </div>

        <div class="sp-field">
          <label class="sp-label" for="regPassword">Kata Sandi</label>
          <div class="sp-input-wrap">
            <input class="sp-input has-toggle" id="regPassword" type="password" autocomplete="new-password" placeholder="Minimal 6 karakter" required />
            <button type="button" class="sp-eye-btn" data-toggle-pw="regPassword" aria-label="Tampilkan kata sandi">
              <i data-lucide="eye" style="width:18px;height:18px"></i>
            </button>
          </div>
          <div class="sp-strength-bar"><div class="sp-strength-fill" id="pwStrengthFill"></div></div>
          <div class="sp-strength-label" id="pwStrengthLabel">Kekuatan kata sandi: Belum diisi</div>
          <div class="sp-field-error" id="regPasswordErr"></div>
        </div>

        <div class="sp-field">
          <label class="sp-label" for="regConfirmPassword">Konfirmasi Kata Sandi</label>
          <div class="sp-input-wrap">
            <input class="sp-input has-toggle" id="regConfirmPassword" type="password" autocomplete="new-password" placeholder="Ulangi kata sandi" required />
            <button type="button" class="sp-eye-btn" data-toggle-pw="regConfirmPassword" aria-label="Tampilkan kata sandi">
              <i data-lucide="eye" style="width:18px;height:18px"></i>
            </button>
          </div>
          <div class="sp-field-error" id="regConfirmErr"></div>
        </div>

        <div class="sp-row-between" style="margin-bottom:1.1rem">
          <label class="sp-checkbox">
            <input type="checkbox" id="termsCheck" />
            <span>Saya setuju dengan <a href="#terms" class="sp-link-btn" onclick="event.preventDefault()">Syarat & Ketentuan</a> serta <a href="#privacy" class="sp-link-btn" onclick="event.preventDefault()">Privasi</a></span>
          </label>
        </div>

        <button type="submit" class="sp-btn sp-btn-primary" id="btnRegisterSubmit">Daftar Akun</button>
      </form>

      <div class="sp-divider">atau daftar dengan</div>

      <div class="sp-social-stack">
        <button type="button" class="sp-btn sp-btn-outline" id="btnGoogleAuth">
          ${renderGoogleIcon()}
          <span>Daftar dengan Google</span>
        </button>
        <button type="button" class="sp-btn sp-btn-outline" data-nav="phone">
          <i data-lucide="smartphone" style="width:18px;height:18px"></i>
          <span>Daftar dengan Nomor HP</span>
        </button>
      </div>

      <div class="sp-auth-footer">
        Sudah punya akun? <button type="button" class="sp-link-btn" data-nav="login">Masuk di sini</button>
      </div>
    `;
  } else if (currentView === 'forgot') {
    container.innerHTML = `
      <h2 class="sp-auth-title">Lupa Kata Sandi?</h2>
      <p class="sp-auth-subtitle">Masukkan email terdaftar, kami akan mengirim tautan reset kata sandi.</p>
      ${configWarning}
      <div id="authErrorBox" class="sp-alert sp-alert-error" role="alert"></div>
      <div id="authSuccessBox" class="sp-alert sp-alert-success" role="status"></div>

      <form id="forgotForm" novalidate>
        <div class="sp-field">
          <label class="sp-label" for="forgotEmail">Email Terdaftar</label>
          <input class="sp-input" id="forgotEmail" type="email" autocomplete="email" placeholder="nama@email.com" required />
          <div class="sp-field-error" id="forgotEmailErr"></div>
        </div>

        <button type="submit" class="sp-btn sp-btn-primary" id="btnForgotSubmit">Kirim Tautan Reset</button>
      </form>

      <div class="sp-auth-footer">
        <button type="button" class="sp-link-btn" data-nav="login">← Kembali ke halaman Masuk</button>
      </div>
    `;
  } else if (currentView === 'phone') {
    container.innerHTML = `
      <h2 class="sp-auth-title">Masuk dengan Nomor HP</h2>
      <p class="sp-auth-subtitle">Kami akan mengirim kode OTP 6 digit melalui SMS.</p>
      ${configWarning}
      <div id="authErrorBox" class="sp-alert sp-alert-error" role="alert"></div>
      <div id="authSuccessBox" class="sp-alert sp-alert-success" role="status"></div>

      <form id="phoneForm" novalidate>
        <div class="sp-field">
          <label class="sp-label" for="phoneNumberInput">Nomor HP</label>
          <div class="sp-phone-group">
            <select class="sp-input" id="countryCodeSelect" aria-label="Kode Negara">
              <option value="+62" selected>🇮🇩 +62</option>
              <option value="+60">🇲🇾 +60</option>
              <option value="+65">🇸🇬 +65</option>
              <option value="+1">🇺🇸 +1</option>
            </select>
            <input class="sp-input" id="phoneNumberInput" type="tel" inputmode="numeric" placeholder="81234567890" required />
          </div>
          <div class="sp-field-error" id="phoneErr"></div>
        </div>

        <div id="recaptcha-container" style="margin-bottom:1rem;display:flex;justify-content:center;"></div>

        <button type="submit" class="sp-btn sp-btn-primary" id="btnSendOtp">Kirim Kode OTP</button>
      </form>

      <form id="otpForm" class="hidden" style="margin-top:1rem" novalidate>
        <div class="sp-field">
          <label class="sp-label" for="otpCodeInput">Kode OTP (6 Digit)</label>
          <input class="sp-input" id="otpCodeInput" type="text" inputmode="numeric" maxlength="6" placeholder="123456" required />
          <div class="sp-field-error" id="otpErr"></div>
        </div>

        <button type="submit" class="sp-btn sp-btn-primary" id="btnVerifyOtp">Verifikasi & Masuk</button>
        <div class="sp-auth-footer" style="margin-top:0.75rem">
          <button type="button" class="sp-link-btn" id="btnResendOtp">Kirim ulang OTP</button>
        </div>
      </form>

      <div class="sp-auth-footer">
        <button type="button" class="sp-link-btn" data-nav="login">← Kembali ke Masuk dengan Email</button>
      </div>
    `;
  } else if (currentView === 'verify-email') {
    const emailText = escapeAuthHtml(currentAuthUser?.email || 'email kamu');
    container.innerHTML = `
      <h2 class="sp-auth-title">Verifikasi Email Kamu</h2>
      <p class="sp-auth-subtitle">Kami telah mengirim tautan verifikasi ke <strong>${emailText}</strong>. Silakan cek kotak masuk atau folder spam.</p>
      <div id="authErrorBox" class="sp-alert sp-alert-error" role="alert"></div>
      <div id="authSuccessBox" class="sp-alert sp-alert-success" role="status"></div>

      <div class="sp-social-stack">
        <button type="button" class="sp-btn sp-btn-primary" id="btnRefreshVerify">
          Saya Sudah Verifikasi (Cek Status)
        </button>
        <button type="button" class="sp-btn sp-btn-outline" id="btnResendVerify">
          Kirim Ulang Email Verifikasi
        </button>
        <button type="button" class="sp-btn sp-btn-outline" id="btnVerifyLogout">
          Keluar & Gunakan Akun Lain
        </button>
      </div>
    `;
  }

  bindAuthEvents();
  if (window.lucide) window.lucide.createIcons();
}

function startOtpCooldown(seconds = 60) {
  const btn = document.getElementById('btnResendOtp');
  if (!btn) return;
  if (otpCooldownTimer) clearInterval(otpCooldownTimer);
  otpCooldownSeconds = seconds;
  btn.disabled = true;
  btn.textContent = `Kirim ulang OTP (${otpCooldownSeconds}d)`;

  otpCooldownTimer = setInterval(() => {
    otpCooldownSeconds -= 1;
    if (otpCooldownSeconds <= 0) {
      clearInterval(otpCooldownTimer);
      otpCooldownTimer = null;
      btn.disabled = false;
      btn.textContent = 'Kirim ulang OTP';
    } else {
      btn.textContent = `Kirim ulang OTP (${otpCooldownSeconds}d)`;
    }
  }, 1000);
}

function bindAuthEvents() {
  document.querySelectorAll('[data-nav]').forEach((el) => {
    el.addEventListener('click', () => {
      currentView = el.getAttribute('data-nav');
      renderAuthView();
    });
  });

  document.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      togglePasswordVisibility(btn.getAttribute('data-toggle-pw'), btn);
    });
  });

  const regPassword = document.getElementById('regPassword');
  if (regPassword) {
    regPassword.addEventListener('input', () => {
      const res = evaluatePasswordStrength(regPassword.value);
      const fill = document.getElementById('pwStrengthFill');
      const label = document.getElementById('pwStrengthLabel');
      if (fill) {
        fill.style.width = `${res.percent}%`;
        fill.style.backgroundColor = res.color;
      }
      if (label) {
        label.textContent = `Kekuatan kata sandi: ${res.label}`;
      }
    });
  }

  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      setAlert(null, '');
      const email = document.getElementById('loginEmail').value;
      const password = document.getElementById('loginPassword').value;
      const rememberMe = document.getElementById('rememberMeCheck').checked;

      const emailErr = validateEmail(email);
      const pwErr = validatePassword(password);
      document.getElementById('loginEmailErr').textContent = emailErr;
      document.getElementById('loginPasswordErr').textContent = pwErr;
      if (emailErr || pwErr) return;

      const btn = document.getElementById('btnLoginSubmit');
      setButtonLoading(btn, true, 'Masuk');
      try {
        await loginWithEmail({ email, password, rememberMe });
      } catch (err) {
        setAlert('error', getIndonesianAuthError(err));
      } finally {
        setButtonLoading(btn, false, 'Masuk');
      }
    });
  }

  const registerForm = document.getElementById('registerForm');
  if (registerForm) {
    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      setAlert(null, '');
      const fullName = document.getElementById('regFullName').value;
      const email = document.getElementById('regEmail').value;
      const password = document.getElementById('regPassword').value;
      const confirmPassword = document.getElementById('regConfirmPassword').value;
      const termsChecked = document.getElementById('termsCheck').checked;

      const nameErr = validateFullName(fullName);
      const emailErr = validateEmail(email);
      const pwErr = validatePassword(password);
      const confirmErr = validateConfirmPassword(password, confirmPassword);

      document.getElementById('regNameErr').textContent = nameErr;
      document.getElementById('regEmailErr').textContent = emailErr;
      document.getElementById('regPasswordErr').textContent = pwErr;
      document.getElementById('regConfirmErr').textContent = confirmErr;

      if (nameErr || emailErr || pwErr || confirmErr) return;
      if (!termsChecked) {
        setAlert('error', 'Kamu harus menyetujui Syarat & Ketentuan terlebih dahulu.');
        return;
      }

      const btn = document.getElementById('btnRegisterSubmit');
      setButtonLoading(btn, true, 'Daftar Akun');
      try {
        await registerWithEmail({ fullName, email, password });
        setAlert('success', 'Akun berhasil dibuat! Cek email kamu untuk verifikasi.');
      } catch (err) {
        setAlert('error', getIndonesianAuthError(err));
      } finally {
        setButtonLoading(btn, false, 'Daftar Akun');
      }
    });
  }

  const forgotForm = document.getElementById('forgotForm');
  if (forgotForm) {
    forgotForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      setAlert(null, '');
      const email = document.getElementById('forgotEmail').value;
      const emailErr = validateEmail(email);
      document.getElementById('forgotEmailErr').textContent = emailErr;
      if (emailErr) return;

      const btn = document.getElementById('btnForgotSubmit');
      setButtonLoading(btn, true, 'Kirim Tautan Reset');
      try {
        await resetPassword(email);
        setAlert('success', 'Tautan reset kata sandi telah dikirim ke email kamu.');
      } catch (err) {
        setAlert('error', getIndonesianAuthError(err));
      } finally {
        setButtonLoading(btn, false, 'Kirim Tautan Reset');
      }
    });
  }

  const btnGoogle = document.getElementById('btnGoogleAuth');
  if (btnGoogle) {
    const defaultGoogleHtml = btnGoogle.innerHTML;
    btnGoogle.addEventListener('click', async () => {
      setAlert(null, '');
      const rememberMe = document.getElementById('rememberMeCheck')?.checked ?? true;
      setButtonLoading(btnGoogle, true, defaultGoogleHtml);
      try {
        const res = await loginWithGoogle({ rememberMe });
        if (res.redirected) {
          showLoading(true, 'Mengalihkan ke Google Sign-In...');
        }
      } catch (err) {
        setAlert('error', getIndonesianAuthError(err));
      } finally {
        if (!hasPendingGoogleRedirect()) {
          setButtonLoading(btnGoogle, false, defaultGoogleHtml);
        }
      }
    });
  }

  const phoneForm = document.getElementById('phoneForm');
  if (phoneForm) {
    if (isFirebaseConfigured()) {
      try {
        initRecaptcha('recaptcha-container');
      } catch (_) {}
    }

    phoneForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      setAlert(null, '');
      const code = document.getElementById('countryCodeSelect').value;
      const rawPhone = document.getElementById('phoneNumberInput').value;
      const phoneErr = validatePhoneNumber(code, rawPhone);
      document.getElementById('phoneErr').textContent = phoneErr;
      if (phoneErr) return;

      const fullPhone = formatPhoneNumber(code, rawPhone);
      const btn = document.getElementById('btnSendOtp');
      setButtonLoading(btn, true, 'Kirim Kode OTP');
      try {
        confirmationResult = await sendPhoneOTP(fullPhone, 'recaptcha-container');
        document.getElementById('otpForm').classList.remove('hidden');
        startOtpCooldown(60);
        setAlert('success', `Kode OTP telah dikirim ke ${fullPhone}.`);
      } catch (err) {
        setAlert('error', getIndonesianAuthError(err));
      } finally {
        setButtonLoading(btn, false, 'Kirim Kode OTP');
      }
    });

    const otpForm = document.getElementById('otpForm');
    otpForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      setAlert(null, '');
      const otpCode = document.getElementById('otpCodeInput').value.trim();
      if (!/^\d{6}$/.test(otpCode)) {
        document.getElementById('otpErr').textContent = 'Masukkan 6 digit angka OTP.';
        return;
      }
      document.getElementById('otpErr').textContent = '';

      const btn = document.getElementById('btnVerifyOtp');
      setButtonLoading(btn, true, 'Verifikasi & Masuk');
      try {
        await verifyPhoneOTP(confirmationResult, otpCode);
      } catch (err) {
        setAlert('error', getIndonesianAuthError(err));
      } finally {
        setButtonLoading(btn, false, 'Verifikasi & Masuk');
      }
    });

    const btnResendOtp = document.getElementById('btnResendOtp');
    btnResendOtp.addEventListener('click', () => {
      phoneForm.dispatchEvent(new Event('submit'));
    });
  }

  const btnRefreshVerify = document.getElementById('btnRefreshVerify');
  if (btnRefreshVerify) {
    btnRefreshVerify.addEventListener('click', async () => {
      setAlert(null, '');
      setButtonLoading(btnRefreshVerify, true, 'Saya Sudah Verifikasi (Cek Status)');
      try {
        const verified = await refreshUserVerification();
        if (verified && currentAuthUser) {
          authSessionVersion += 1;
          await showProtectedApp(currentAuthUser, authSessionVersion);
        } else {
          setAlert('error', 'Email kamu belum terverifikasi. Klik tautan di email lalu coba lagi.');
        }
      } catch (err) {
        setAlert('error', getIndonesianAuthError(err));
      } finally {
        setButtonLoading(btnRefreshVerify, false, 'Saya Sudah Verifikasi (Cek Status)');
      }
    });
  }

  const btnResendVerify = document.getElementById('btnResendVerify');
  if (btnResendVerify) {
    btnResendVerify.addEventListener('click', async () => {
      setAlert(null, '');
      setButtonLoading(btnResendVerify, true, 'Kirim Ulang Email Verifikasi');
      try {
        await resendVerificationEmail();
        setAlert('success', 'Email verifikasi baru telah dikirim.');
      } catch (err) {
        setAlert('error', getIndonesianAuthError(err));
      } finally {
        setButtonLoading(btnResendVerify, false, 'Kirim Ulang Email Verifikasi');
      }
    });
  }

  const btnVerifyLogout = document.getElementById('btnVerifyLogout');
  if (btnVerifyLogout) {
    btnVerifyLogout.addEventListener('click', async () => {
      await logoutUser();
    });
  }
}

function mountAuthShell() {
  const authScreen = document.getElementById('authScreen');
  if (!authScreen) return;

  authScreen.innerHTML = `
    <div class="sp-auth-shell">
      <section class="sp-auth-left" aria-label="Tentang SavingPocket">
        <div class="sp-visual-backdrop" aria-hidden="true">
          <img src="assets/visual_login.jpeg" alt="SavingPocket Visual" class="sp-visual-photo" />
          <div class="sp-visual-scrim"></div>
        </div>

        <div class="sp-auth-brand-top">
          <div class="sp-brand-badge">
            <img src="assets/applogo.jpeg" alt="Logo SavingPocket" class="sp-brand-logo-img" onerror="this.style.display='none'">
            <span class="sp-brand-wordmark">Saving<span style="color:var(--cyan)">Pocket</span><span class="brand-dot"></span></span>
          </div>
        </div>

        <div class="sp-auth-story">
          <h1>Small Steps. Bigger Financial Dreams.</h1>
          <p>Mulai kelola uangmu, bangun kebiasaan baik, dan wujudkan tujuan finansialmu bersama SavingPocket.</p>
        </div>
      </section>

      <section class="sp-auth-right" aria-label="Formulir Autentikasi">
        <div class="sp-auth-card">
          <div class="sp-auth-header">
            <div class="sp-logo-lockup">
              <img src="assets/applogo.jpeg" alt="Logo SavingPocket" class="canva-logo" onerror="this.style.display='none'">
              <span class="text-2xl font-extrabold tracking-tight sp-logo-brand" style="color:var(--text)">
                Saving<span style="color:var(--cyan)">Pocket</span><span class="brand-dot"></span>
              </span>
            </div>
            <button type="button" class="sp-theme-btn" id="authThemeToggle" aria-label="Ganti tema">
              <i data-lucide="moon" style="width:18px;height:18px"></i>
            </button>
          </div>
          <div id="authFormContainer"></div>
        </div>
      </section>
    </div>
  `;

  const authThemeBtn = document.getElementById('authThemeToggle');
  if (authThemeBtn) {
    const syncAuthThemeIcon = () => {
      const isDark = document.documentElement.dataset.theme === 'dark';
      authThemeBtn.innerHTML = `<i data-lucide="${isDark ? 'sun' : 'moon'}" style="width:18px;height:18px"></i>`;
      if (window.lucide) window.lucide.createIcons();
    };
    syncAuthThemeIcon();
    authThemeBtn.addEventListener('click', () => {
      if (typeof window.applyTheme === 'function') {
        window.applyTheme(document.documentElement.dataset.theme !== 'dark');
      }
      syncAuthThemeIcon();
    });
  }

  renderAuthView();
}

export async function initAuthSystem() {
  const pendingRedirect = hasPendingGoogleRedirect();
  showLoading(true, pendingRedirect ? 'Menyelesaikan login Google...' : 'Memeriksa sesi SavingPocket...');
  mountAuthShell();

  // Safety guard: never leave the user trapped on an infinite loading screen
  let authSettled = false;
  const loadingTimeout = setTimeout(() => {
    if (!authSettled) {
      showLoading(false);
      showAuthScreen();
      renderAuthView();
      setAlert('error', 'Koneksi autentikasi terlalu lama. Periksa jaringan atau muat ulang halaman.');
    }
  }, 12000);

  const { configured } = await initFirebase();
  if (!configured) {
    authSettled = true;
    clearTimeout(loadingTimeout);
    showLoading(false);
    showAuthScreen();
    renderAuthView();
    return;
  }

  // Expose auth helpers globally for index.html before subscribing
  window.spLogout = logoutUser;
  window.spGetIdToken = getFreshIdToken;
  window.spGetCurrentUser = () => currentAuthUser;
  window.spUploadAvatar = async (file, onProgress) => {
    if (!currentAuthUser?.uid) throw new Error('Pengguna belum masuk.');
    return uploadProfilePicture(currentAuthUser.uid, file, onProgress);
  };

  let redirectError = null;
  try {
    await handleGoogleRedirectResult();
  } catch (err) {
    redirectError = err;
  }

  subscribeToAuthChanges(async (user) => {
    authSettled = true;
    clearTimeout(loadingTimeout);

    const myVersion = ++authSessionVersion;
    currentAuthUser = user || null;

    if (!user) {
      activeHydratedUid = null;
      if (typeof window.spOnSignedOut === 'function') {
        window.spOnSignedOut();
      }
      if (currentView === 'verify-email') currentView = 'login';
      showLoading(false);
      showAuthScreen();
      renderAuthView();
      if (redirectError) {
        setAlert('error', getIndonesianAuthError(redirectError));
        redirectError = null;
      }
      return;
    }

    const providers = (user.providerData || []).map((p) => p.providerId);
    const isPasswordOnly = providers.includes('password') && !providers.includes('google.com') && !providers.includes('phone');
    if (isPasswordOnly && !user.emailVerified) {
      activeHydratedUid = null;
      currentView = 'verify-email';
      showLoading(false);
      showAuthScreen();
      renderAuthView();
      return;
    }

    await showProtectedApp(user, myVersion);
  });
}
