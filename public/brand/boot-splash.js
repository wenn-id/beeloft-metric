(() => {
  const root = document.documentElement;
  try {
    const saved = window.localStorage.getItem('bm_theme');
    if (saved === 'dark' || saved === 'light') {
      root.setAttribute('data-theme', saved);
    }
  } catch {
    // Ignore storage restrictions (private browsing / sandboxed contexts)
  }

  const pathname = window.location.pathname || '/';
  const skipSplash =
    pathname.startsWith('/bio/') || pathname.startsWith('/public/smartlink/');

  if (skipSplash) {
    root.setAttribute('data-voution-splash', 'skip');
    return;
  }

  root.setAttribute('data-voution-splash', 'active');
  window.__voutionSplashStart = performance.now();

  // Hard safety fallback so the splash can never block the page if app boot stalls
  window.setTimeout(() => {
    if (root.getAttribute('data-voution-splash') === 'active') {
      root.setAttribute('data-voution-splash', 'done');
      window.setTimeout(() => {
        document.getElementById('voution-boot-splash')?.remove();
      }, 600);
    }
  }, 3800);
})();
