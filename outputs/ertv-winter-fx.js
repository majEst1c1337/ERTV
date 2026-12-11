/* ERTV Winter Major — Live Mouse Parallax & Ambient Snowfall FX */
(() => {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const home = document.querySelector('.home');
  const canvas = document.getElementById('snowCanvas');

  /* 1. Live Mouse-Position Parallax for Winter Dust2 Hero */
  let targetX = 0;
  let targetY = 0;
  let currentX = 0;
  let currentY = 0;
  let windBias = 0;

  if (!reduced) {
    window.addEventListener(
      'pointermove',
      (e) => {
        const nx = (e.clientX / Math.max(window.innerWidth, 1) - 0.5) * 2;
        const ny = (e.clientY / Math.max(window.innerHeight, 1) - 0.5) * 2;
        targetX = Math.max(-1, Math.min(1, nx));
        targetY = Math.max(-1, Math.min(1, ny));
        windBias = targetX * 0.65;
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
  }

  /* 2. Multi-Depth Winter Snowfall Canvas */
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

    const count = Math.min(82, Math.max(36, Math.round(width / 19)));
    flakes = Array.from({ length: count }, () => {
      const depth = Math.random(); // 0 = far, 1 = near
      const isGoldSpark = Math.random() < 0.14;
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.9 + depth * 2.5,
        vy: 0.32 + depth * 0.95,
        vx: (Math.random() - 0.5) * 0.4,
        phase: Math.random() * Math.PI * 2,
        wobble: 0.25 + depth * 0.55,
        alpha: 0.18 + depth * 0.52,
        gold: isGoldSpark,
        depth,
      };
    });
  }

  if (canvas && ctx) {
    initFlakes();
    window.addEventListener('resize', initFlakes, { passive: true });
    if (reduced) {
      // Draw a gentle static winter bokeh snow layer when reduced motion is enabled
      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = f.gold
          ? `rgba(255, 224, 138, ${(f.alpha * 0.75).toFixed(3)})`
          : `rgba(224, 244, 255, ${(f.alpha * 0.85).toFixed(3)})`;
        ctx.fill();
      }
    }
  }

  let t = 0;
  function tick() {
    if (document.hidden) {
      requestAnimationFrame(tick);
      return;
    }
    t += 0.012;

    if (!reduced && home) {
      // Smooth spring-lerp + gentle breathing drift even when cursor is still
      const idleX = Math.sin(t * 0.45) * 0.12;
      const idleY = Math.cos(t * 0.35) * 0.1;
      currentX += (targetX + idleX - currentX) * 0.055;
      currentY += (targetY + idleY - currentY) * 0.055;

      home.style.setProperty('--px', `${(-currentX * 26).toFixed(2)}px`);
      home.style.setProperty('--py', `${(-currentY * 18).toFixed(2)}px`);
      home.style.setProperty('--ax', `${(currentX * 16).toFixed(2)}px`);
      home.style.setProperty('--ay', `${(currentY * 12).toFixed(2)}px`);
    }

    if (!reduced && ctx && flakes.length) {
      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        f.y += f.vy;
        f.x += f.vx + Math.sin(t * 1.4 + f.phase) * f.wobble + windBias * (0.35 + f.depth * 0.9);

        if (f.y > height + 8) {
          f.y = -8;
          f.x = Math.random() * width;
        }
        if (f.x > width + 10) f.x = -10;
        if (f.x < -10) f.x = width + 10;

        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        if (f.gold) {
          ctx.fillStyle = `rgba(255, 224, 138, ${(f.alpha * 0.85).toFixed(3)})`;
        } else {
          ctx.fillStyle = `rgba(224, 244, 255, ${f.alpha.toFixed(3)})`;
        }
        ctx.fill();
      }
    }

    requestAnimationFrame(tick);
  }

  if (!reduced) {
    requestAnimationFrame(tick);
  }
})();
