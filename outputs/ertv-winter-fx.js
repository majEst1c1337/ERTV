/* ERTV Winter — Preloader, Background-Only Mouse Parallax & Gentle Snowfall FX */
(() => {
  document.documentElement.dataset.season = 'winter';
  try { localStorage.removeItem('ertv-season'); } catch {}

  const preloader = document.getElementById('ertvPreloader');
  const home = document.querySelector('.home');
  const canvas = document.getElementById('snowCanvas');

  /* 1. Cinematic Orbital Ring Preloader with Live Percentage Counter */
  if (preloader) {
    const barFill = document.getElementById('preloaderBarFill');
    const pctEl = document.getElementById('preloaderPct');
    const statusEl = document.getElementById('preloaderStatus');
    const duration = 1400;
    const startTime = performance.now();

    const finishPreloader = () => {
      if (preloader.dataset.done) return;
      preloader.dataset.done = '1';
      if (barFill) barFill.style.width = '100%';
      if (pctEl) pctEl.textContent = '100%';
      if (statusEl) statusEl.textContent = 'ARENA READY';
      preloader.classList.add('is-leaving');
      setTimeout(() => {
        preloader.classList.add('is-hidden');
        document.body.classList.add('site-ready');
      }, 600);
    };

    const stepLoader = (now) => {
      if (preloader.dataset.done) return;
      const raw = Math.min(1, (now - startTime) / duration);
      // Smooth ease-out cubic progression
      const eased = 1 - Math.pow(1 - raw, 3);
      const pct = Math.min(100, Math.round(eased * 100));
      if (barFill) barFill.style.width = `${pct}%`;
      if (pctEl) pctEl.textContent = `${String(pct).padStart(2, '0')}%`;
      if (statusEl) {
        statusEl.textContent = pct < 45 ? 'INITIALIZING' : pct < 92 ? 'ESPORTS LEAGUE' : 'ARENA READY';
      }
      if (raw < 1) {
        requestAnimationFrame(stepLoader);
      } else {
        setTimeout(finishPreloader, 120);
      }
    };

    requestAnimationFrame(stepLoader);
    setTimeout(finishPreloader, 2400);
    preloader.addEventListener('click', finishPreloader, { once: true });
  } else {
    document.body.classList.add('site-ready');
  }

  /* 2. Background-Only Smooth Mouse Parallax */
  let targetX = 0;
  let targetY = 0;
  let currentX = 0;
  let currentY = 0;
  let windBias = 0;

  window.addEventListener(
    'pointermove',
    (e) => {
      const nx = (e.clientX / Math.max(window.innerWidth, 1) - 0.5) * 2;
      const ny = (e.clientY / Math.max(window.innerHeight, 1) - 0.5) * 2;
      targetX = Math.max(-1, Math.min(1, nx));
      targetY = Math.max(-1, Math.min(1, ny));
      windBias = targetX * 0.45;
    },
    { passive: true }
  );

  window.addEventListener(
    'pointerleave',
    () => {
      targetX = 0;
      targetY = 0;
      windBias = 0;
    },
    { passive: true }
  );

  /* 3. Gentle Eye-Friendly Live Snowfall Canvas */
  const ctx = canvas ? canvas.getContext('2d') : null;
  let width = 0;
  let height = 0;
  let flakes = [];

  function initFlakes() {
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const count = Math.min(48, Math.max(24, Math.round(width / 32)));
    flakes = Array.from({ length: count }, () => {
      const depth = Math.random();
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.8 + depth * 1.7,
        vy: 0.26 + depth * 0.52,
        vx: (Math.random() - 0.5) * 0.25,
        phase: Math.random() * Math.PI * 2,
        wobble: 0.16 + depth * 0.34,
        alpha: 0.15 + depth * 0.38,
        gold: Math.random() < 0.12,
        depth,
      };
    });
  }

  if (canvas && ctx) {
    initFlakes();
    window.addEventListener('resize', initFlakes, { passive: true });
  }

  let t = 0;
  function tick() {
    if (!document.hidden) {
      t += 0.011;

      if (home) {
        const idleX = Math.sin(t * 0.42) * 0.16;
        const idleY = Math.cos(t * 0.32) * 0.12;
        currentX += (targetX + idleX - currentX) * 0.065;
        currentY += (targetY + idleY - currentY) * 0.065;

        home.style.setProperty('--px', `${(-currentX * 24).toFixed(2)}px`);
        home.style.setProperty('--py', `${(-currentY * 16).toFixed(2)}px`);
        home.style.setProperty('--gx', `${(currentX * 10).toFixed(2)}px`);
      }

      if (ctx && flakes.length) {
        ctx.clearRect(0, 0, width, height);
        for (let i = 0; i < flakes.length; i++) {
          const f = flakes[i];
          f.y += f.vy;
          f.x += f.vx + Math.sin(t * 1.2 + f.phase) * f.wobble + windBias * (0.25 + f.depth * 0.65);

          if (f.y > height + 8) {
            f.y = -8;
            f.x = Math.random() * width;
          }
          if (f.x > width + 10) f.x = -10;
          if (f.x < -10) f.x = width + 10;

          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fillStyle = f.gold
            ? `rgba(255, 224, 145, ${(f.alpha * 0.85).toFixed(3)})`
            : `rgba(225, 244, 255, ${f.alpha.toFixed(3)})`;
          ctx.fill();
        }
      }
    }

    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
})();
