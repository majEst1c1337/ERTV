/* ERTV 4-Season Engine — Preloader, Season Switcher, Live Mouse Parallax & Seasonal Particles */
(() => {
  const preloader = document.getElementById('ertvPreloader');
  const home = document.querySelector('.home');
  const canvas = document.getElementById('snowCanvas');

  const SEASONS = {
    winter: { icon: '❄', label: 'Зима', themeColor: '#050914' },
    spring: { icon: '✿', label: 'Весна', themeColor: '#080b14' },
    summer: { icon: '☀', label: 'Лето', themeColor: '#0b0a0e' },
    autumn: { icon: '🍂', label: 'Осень', themeColor: '#0d0908' },
  };

  let activeSeason = localStorage.getItem('ertv-season');
  if (!SEASONS[activeSeason]) activeSeason = 'winter';

  function applySeason(season, announce = false) {
    if (!SEASONS[season]) season = 'winter';
    activeSeason = season;
    document.documentElement.dataset.season = season;
    localStorage.setItem('ertv-season', season);

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', SEASONS[season].themeColor);

    const toggle = document.getElementById('seasonToggle');
    if (toggle) {
      const ico = toggle.querySelector('.season-ico');
      const txt = toggle.querySelector('.season-lbl');
      if (ico) ico.textContent = SEASONS[season].icon;
      if (txt) txt.textContent = SEASONS[season].label;
    }

    document.querySelectorAll('[data-set-season]').forEach((btn) => {
      const isMatch = btn.dataset.setSeason === season;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', String(isMatch));
    });

    initParticles();

    if (announce && typeof window.toast === 'function') {
      window.toast(`Сезон переключён: ${SEASONS[season].label}`);
    }
  }

  /* Wire Season Switcher UI */
  const seasonToggle = document.getElementById('seasonToggle');
  const seasonMenu = document.getElementById('seasonMenu');
  if (seasonToggle && seasonMenu) {
    seasonToggle.onclick = (e) => {
      e.stopPropagation();
      const willOpen = seasonMenu.hidden;
      seasonMenu.hidden = !willOpen;
      seasonToggle.setAttribute('aria-expanded', String(willOpen));
    };

    seasonMenu.querySelectorAll('[data-set-season]').forEach((btn) => {
      btn.onclick = () => {
        applySeason(btn.dataset.setSeason, true);
        seasonMenu.hidden = true;
        seasonToggle.setAttribute('aria-expanded', 'false');
      };
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.season-switcher')) {
        seasonMenu.hidden = true;
        seasonToggle.setAttribute('aria-expanded', 'false');
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !seasonMenu.hidden) {
        seasonMenu.hidden = true;
        seasonToggle.setAttribute('aria-expanded', 'false');
      }
    });
  }

  /* 1. Cinematic Split-Bracket Intro Preloader */
  if (preloader) {
    const finishPreloader = () => {
      if (preloader.dataset.done) return;
      preloader.dataset.done = '1';
      preloader.classList.add('is-leaving');
      setTimeout(() => {
        preloader.classList.add('is-hidden');
        document.body.classList.add('site-ready');
      }, 620);
    };

    const startTime = performance.now();
    const minDuration = 1450;

    const scheduleHide = () => {
      const elapsed = performance.now() - startTime;
      const wait = Math.max(0, minDuration - elapsed);
      setTimeout(finishPreloader, wait);
    };

    if (document.readyState === 'complete') {
      scheduleHide();
    } else {
      window.addEventListener('load', scheduleHide, { once: true });
      setTimeout(finishPreloader, 2600);
    }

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

  /* 3. Gentle 4-Season Ambient Particle Canvas */
  const ctx = canvas ? canvas.getContext('2d') : null;
  let width = 0;
  let height = 0;
  let particles = [];

  function initParticles() {
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const baseCount = Math.min(46, Math.max(22, Math.round(width / 34)));
    const count = activeSeason === 'autumn' || activeSeason === 'spring' ? Math.round(baseCount * 0.78) : baseCount;

    particles = Array.from({ length: count }, () => {
      const depth = Math.random();
      const autumnColors = ['#ffa447', '#e8683a', '#ffd06b', '#d94c4c'];
      const springColors = ['#ffb7d5', '#ffd6e8', '#ff9ec7', '#fff0f6'];
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: activeSeason === 'winter' ? 0.8 + depth * 1.7 : activeSeason === 'summer' ? 0.9 + depth * 1.6 : 2.4 + depth * 3.4,
        vy:
          activeSeason === 'summer'
            ? -(0.16 + depth * 0.34)
            : activeSeason === 'winter'
            ? 0.26 + depth * 0.52
            : 0.32 + depth * 0.58,
        vx: (Math.random() - 0.5) * 0.32,
        phase: Math.random() * Math.PI * 2,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.025,
        wobble: 0.18 + depth * 0.42,
        alpha: 0.16 + depth * 0.4,
        gold: Math.random() < 0.14,
        color:
          activeSeason === 'autumn'
            ? autumnColors[Math.floor(Math.random() * autumnColors.length)]
            : springColors[Math.floor(Math.random() * springColors.length)],
        depth,
      };
    });
  }

  applySeason(activeSeason, false);
  if (canvas && ctx) {
    window.addEventListener('resize', initParticles, { passive: true });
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

      if (ctx && particles.length) {
        ctx.clearRect(0, 0, width, height);
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          p.y += p.vy;
          p.x += p.vx + Math.sin(t * 1.2 + p.phase) * p.wobble + windBias * (0.25 + p.depth * 0.65);
          p.rot += p.vrot;

          if (p.vy > 0 && p.y > height + 12) {
            p.y = -12;
            p.x = Math.random() * width;
          } else if (p.vy < 0 && p.y < -12) {
            p.y = height + 12;
            p.x = Math.random() * width;
          }
          if (p.x > width + 14) p.x = -14;
          if (p.x < -14) p.x = width + 14;

          if (activeSeason === 'winter') {
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fillStyle = p.gold
              ? `rgba(255, 224, 145, ${(p.alpha * 0.85).toFixed(3)})`
              : `rgba(225, 244, 255, ${p.alpha.toFixed(3)})`;
            ctx.fill();
          } else if (activeSeason === 'summer') {
            const pulse = 0.55 + 0.45 * Math.sin(t * 2.4 + p.phase);
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fillStyle = p.gold
              ? `rgba(217, 250, 85, ${(p.alpha * pulse).toFixed(3)})`
              : `rgba(255, 210, 125, ${(p.alpha * pulse).toFixed(3)})`;
            ctx.fill();
          } else if (activeSeason === 'spring') {
            // Soft cherry blossom sakura petal
            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.globalAlpha = p.alpha * 0.92;
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.ellipse(0, 0, p.r, p.r * 0.54, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          } else {
            // Tumbling autumn leaf silhouette
            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.globalAlpha = p.alpha * 0.9;
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.moveTo(0, -p.r);
            ctx.quadraticCurveTo(p.r * 0.95, 0, 0, p.r);
            ctx.quadraticCurveTo(-p.r * 0.95, 0, 0, -p.r);
            ctx.fill();
            ctx.restore();
          }
        }
      }
    }

    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
})();
