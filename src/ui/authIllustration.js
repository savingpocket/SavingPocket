export function renderAuthIllustration() {
  return `
    <div class="sp-illus-stage" aria-hidden="true">
      <div class="sp-illus-glow sp-glow-cyan"></div>
      <div class="sp-illus-glow sp-glow-yellow"></div>

      <!-- Floating Coin Top Left -->
      <div class="sp-float-item sp-coin-1">
        <svg viewBox="0 0 64 64" width="54" height="54" fill="none">
          <defs>
            <linearGradient id="coinGrad1" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#FFF099"/>
              <stop offset="55%" stop-color="#FFDE59"/>
              <stop offset="100%" stop-color="#EAB308"/>
            </linearGradient>
          </defs>
          <circle cx="32" cy="32" r="28" fill="url(#coinGrad1)" stroke="#FFFFFF" stroke-width="2.5"/>
          <circle cx="32" cy="32" r="20" stroke="#B45309" stroke-opacity="0.28" stroke-width="2" stroke-dasharray="4 3"/>
          <text x="32" y="38" text-anchor="middle" font-family="Outfit, sans-serif" font-weight="800" font-size="18" fill="#854D0E">Rp</text>
        </svg>
      </div>

      <!-- Floating Mini Card Top Right -->
      <div class="sp-float-item sp-card-mini">
        <div class="sp-mini-card-inner">
          <div class="sp-mini-chip"></div>
          <div class="sp-mini-lines">
            <span></span>
            <span class="short"></span>
          </div>
          <div class="sp-mini-badge">+18.4%</div>
        </div>
      </div>

      <!-- Center 3D-Inspired Savings Jar -->
      <div class="sp-jar-wrap">
        <svg viewBox="0 0 240 260" width="220" height="238" fill="none">
          <defs>
            <linearGradient id="jarBody" x1="40" y1="60" x2="200" y2="240" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.92"/>
              <stop offset="100%" stop-color="#E0F7FA" stop-opacity="0.68"/>
            </linearGradient>
            <linearGradient id="jarLiquid" x1="50" y1="130" x2="190" y2="235" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#0CC0DF" stop-opacity="0.88"/>
              <stop offset="100%" stop-color="#089BB5" stop-opacity="0.96"/>
            </linearGradient>
            <linearGradient id="jarLid" x1="65" y1="24" x2="175" y2="54" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#FFDE59"/>
              <stop offset="100%" stop-color="#EAB308"/>
            </linearGradient>
          </defs>

          <!-- Jar Shadow -->
          <ellipse cx="120" cy="242" rx="74" ry="11" fill="#0B192C" fill-opacity="0.14"/>

          <!-- Jar Glass Body -->
          <rect x="48" y="54" width="144" height="178" rx="38" fill="url(#jarBody)" stroke="#0CC0DF" stroke-opacity="0.45" stroke-width="3"/>

          <!-- Savings Liquid -->
          <path d="M52 142 C82 130, 158 154, 188 140 L188 194 C188 214, 172 228, 152 228 L88 228 C68 228, 52 214, 52 194 Z" fill="url(#jarLiquid)"/>

          <!-- Coins Inside Jar -->
          <circle cx="92" cy="196" r="14" fill="#FFDE59" stroke="#FFFFFF" stroke-width="2"/>
          <circle cx="122" cy="204" r="15" fill="#FFDE59" stroke="#FFFFFF" stroke-width="2"/>
          <circle cx="150" cy="192" r="13" fill="#FFF099" stroke="#FFFFFF" stroke-width="2"/>

          <!-- Glass Highlight -->
          <rect x="64" y="72" width="14" height="126" rx="7" fill="#FFFFFF" fill-opacity="0.55"/>

          <!-- Jar Lid -->
          <rect x="66" y="28" width="108" height="28" rx="12" fill="url(#jarLid)" stroke="#FFFFFF" stroke-width="2.5"/>
          <rect x="102" y="34" width="36" height="6" rx="3" fill="#854D0E" fill-opacity="0.4"/>
        </svg>
      </div>

      <!-- Floating Goal Pill Bottom Left -->
      <div class="sp-float-item sp-goal-pill">
        <span class="sp-goal-dot"></span>
        <div>
          <div class="sp-goal-title">Dana Darurat</div>
          <div class="sp-goal-sub">Rp 4.500.000 / 5jt</div>
        </div>
      </div>

      <!-- Floating Coin Bottom Right -->
      <div class="sp-float-item sp-coin-2">
        <svg viewBox="0 0 48 48" width="40" height="40" fill="none">
          <circle cx="24" cy="24" r="21" fill="#0CC0DF" stroke="#FFFFFF" stroke-width="2.5"/>
          <path d="M18 24L22 28L31 19" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </div>
    </div>
  `;
}
