let deferredInstallPrompt = null;

function isStandaloneMode() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  );
}

function isIosDevice() {
  const ua = window.navigator.userAgent || '';
  return /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function syncThemeColorMeta() {
  const meta = document.getElementById('themeColorMeta');
  if (!meta) return;
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  meta.setAttribute('content', isDark ? '#07111a' : '#0cc0df');
}

function updateInstallUi() {
  const installBtn = document.getElementById('btnInstallPwa');
  const installedBadge = document.getElementById('pwaInstalledBadge');
  if (!installBtn || !installedBadge) return;

  if (isStandaloneMode()) {
    installBtn.classList.add('hidden');
    installedBadge.classList.remove('hidden');
  } else {
    installBtn.classList.remove('hidden');
    installedBadge.classList.add('hidden');
  }
}

function openInstallHelpModal() {
  const modal = document.getElementById('pwaInstallHelpModal');
  const helpText = document.getElementById('pwaInstallHelpText');
  if (!modal) return;

  if (helpText) {
    if (isIosDevice()) {
      helpText.innerHTML =
        'Di Safari iPhone/iPad, ketuk ikon <b>Share</b> (kotak dengan panah ke atas) di bagian bawah, lalu pilih <b>Tambahkan ke Layar Utama</b> (<i>Add to Home Screen</i>).';
    } else {
      helpText.innerHTML =
        'Buka menu browser (ikon titik tiga <b>⋮</b> atau ikon install di address bar), lalu pilih <b>Install aplikasi</b> atau <b>Tambahkan ke Layar Utama</b>.';
    }
  }

  modal.classList.remove('hidden');
  document.body.classList.add('modal-open');
}

function closeInstallHelpModal() {
  const modal = document.getElementById('pwaInstallHelpModal');
  if (!modal) return;
  modal.classList.add('hidden');
  document.body.classList.remove('modal-open');
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const isLocalhost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  if (window.location.protocol !== 'https:' && !isLocalhost) return;

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch((err) => {
        console.warn('[PWA] Gagal mendaftarkan service worker:', err?.message || err);
      });
  });
}

export function initPwa() {
  registerServiceWorker();
  syncThemeColorMeta();
  updateInstallUi();

  const themeObserver = new MutationObserver(() => syncThemeColorMeta());
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    updateInstallUi();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    updateInstallUi();
  });

  const standaloneMedia = window.matchMedia('(display-mode: standalone)');
  if (typeof standaloneMedia.addEventListener === 'function') {
    standaloneMedia.addEventListener('change', updateInstallUi);
  }

  const installBtn = document.getElementById('btnInstallPwa');
  if (installBtn) {
    installBtn.addEventListener('click', async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        try {
          await deferredInstallPrompt.userChoice;
        } finally {
          deferredInstallPrompt = null;
          updateInstallUi();
        }
        return;
      }
      openInstallHelpModal();
    });
  }

  const closeBtn = document.getElementById('btnClosePwaInstallHelp');
  if (closeBtn) {
    closeBtn.addEventListener('click', closeInstallHelpModal);
  }

  const modal = document.getElementById('pwaInstallHelpModal');
  if (modal) {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeInstallHelpModal();
    });
  }
}
