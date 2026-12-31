(function () {
  const themeNames = ['classic', 'christmas', 'ocean', 'aurora'];
  const cacheKey = 'siteThemeSettings';
  const defaultSettings = { theme: 'christmas', christmasAnimation: true, festiveEnabled: true };

  function applySiteTheme(settings) {
    const selectedTheme = themeNames.includes(settings?.theme) ? settings.theme : 'classic';
    const festiveEnabled = settings?.festiveEnabled !== false;
    const theme = selectedTheme === 'christmas' && !festiveEnabled ? 'classic' : selectedTheme;
    const animation = festiveEnabled && Boolean(settings?.christmasAnimation) && selectedTheme === 'christmas';
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const day = now.getDate();
    const isNewYearSeason = month === 0 && day <= 7;
    const isNewYearEve = month === 11 && day === 31;
    const celebrationYear = isNewYearEve ? year + 1 : year;

    document.body.dataset.siteTheme = theme;
    document.body.dataset.christmasAnimation = animation ? 'on' : 'off';
    document.getElementById('christmasSnow')?.remove();
    document.getElementById('festiveBanner')?.remove();
    document.getElementById('newYearCelebration')?.remove();

    if (festiveEnabled) {
      const banner = document.createElement('div');
      banner.id = 'festiveBanner';
      banner.className = `festive-banner${isNewYearSeason || isNewYearEve ? ' new-year-banner' : ''}`;
      banner.setAttribute('role', 'status');
      const festiveText = isNewYearSeason
        ? `Happy New Year ${celebrationYear} · Heri ya Mwaka Mpya`
        : isNewYearEve
          ? `Karibu ${celebrationYear} · Happy New Year`
          : 'Heri ya Krismasi · Happy New Year';
      banner.innerHTML = `<span aria-hidden="true">✦</span><span>${festiveText}</span><span aria-hidden="true">✦</span>`;
      document.body.prepend(banner);

      if (isNewYearSeason && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const fireworks = document.createElement('div');
        fireworks.id = 'newYearCelebration';
        fireworks.className = 'new-year-celebration';
        fireworks.setAttribute('aria-hidden', 'true');
        for (let index = 0; index < 18; index += 1) {
          const spark = document.createElement('span');
          spark.style.setProperty('--spark-x', `${8 + ((index * 29) % 84)}vw`);
          spark.style.setProperty('--spark-delay', `${(index % 9) * 0.42}s`);
          spark.style.setProperty('--spark-color', ['#f8d77b', '#b9323a', '#55d6bd', '#b7c5ff'][index % 4]);
          fireworks.appendChild(spark);
        }
        document.body.appendChild(fireworks);
      }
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

  const updateDynamicYear = () => {
    document.querySelectorAll('[data-current-year]').forEach((element) => {
      element.textContent = String(new Date().getFullYear());
    });
  };
  updateDynamicYear();
  window.setInterval(updateDynamicYear, 60_000);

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
