(function () {
  const themeNames = ['classic', 'christmas', 'ocean', 'aurora'];
  const cacheKey = 'siteThemeSettings';
  const defaultSettings = { theme: 'christmas', christmasAnimation: true, seasonalEnabled: true };

  function applySiteTheme(settings) {
    const seasonalEnabled = settings?.seasonalEnabled !== false;
    const selectedTheme = themeNames.includes(settings?.theme) ? settings.theme : 'christmas';
    const theme = seasonalEnabled || selectedTheme !== 'christmas' ? selectedTheme : 'classic';
    const animation = seasonalEnabled && Boolean(settings?.christmasAnimation);
    document.body.dataset.siteTheme = theme;
    document.body.dataset.seasonalEnabled = seasonalEnabled ? 'on' : 'off';
    document.body.dataset.christmasAnimation = animation ? 'on' : 'off';
    document.getElementById('christmasSnow')?.remove();
    document.getElementById('seasonalGreeting')?.remove();

    if (seasonalEnabled) {
      const greeting = document.createElement('div');
      greeting.id = 'seasonalGreeting';
      greeting.className = 'seasonal-greeting';
      greeting.setAttribute('role', 'note');
      greeting.innerHTML = '<span class="seasonal-greeting-stars" aria-hidden="true">✦</span><span>Heri ya Krismasi <span aria-hidden="true">·</span> Heri ya Mwaka Mpya 2027</span><span class="seasonal-greeting-stars" aria-hidden="true">✦</span>';
      const pageRoot = document.querySelector('.admin-shell, .app-shell, .auth-layout') || document.body.firstElementChild;
      if (pageRoot) document.body.insertBefore(greeting, pageRoot);
      else document.body.appendChild(greeting);
    }

    if (!animation || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const snow = document.createElement('div');
    snow.id = 'christmasSnow';
    snow.className = 'christmas-snow';
    snow.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < 28; index += 1) {
      const flake = document.createElement('span');
      flake.textContent = index % 4 === 0 ? '+' : '•';
      flake.style.setProperty('--snow-left', `${(index * 37 + 11) % 100}%`);
      flake.style.setProperty('--snow-delay', `${(index % 13) * -1.7}s`);
      flake.style.setProperty('--snow-duration', `${12 + (index % 9)}s`);
      flake.style.setProperty('--snow-size', `${7 + (index % 8)}px`);
      flake.style.setProperty('--snow-drift', `${(index % 2 ? 1 : -1) * (18 + index % 30)}px`);
      snow.appendChild(flake);
    }
    document.body.appendChild(snow);
  }

  window.applySiteTheme = applySiteTheme;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
    if (cached) applySiteTheme(cached);
  } catch (error) {}

  async function refreshSiteTheme() {
    try {
      const response = await fetch('/api/site-theme', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error('Theme unavailable');
      applySiteTheme(result.data);
      try { localStorage.setItem(cacheKey, JSON.stringify(result.data)); } catch (error) {}
    } catch (error) {
      if (!document.body.dataset.siteTheme) applySiteTheme(defaultSettings);
    }
  }

  refreshSiteTheme();
  window.setInterval(() => {
    if (document.visibilityState === 'visible') refreshSiteTheme();
  }, 60_000);
})();
