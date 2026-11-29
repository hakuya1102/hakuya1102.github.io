(() => {
  'use strict';

  const canvas = document.getElementById('sheet');
  if (!canvas) return;

  document.body.classList.add('view-home');
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------------------------------------------------------------------------
  // 1. Deterministic PRNG (Mulberry32)
  // ---------------------------------------------------------------------------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  }

  function easeOutBack(t) {
    const x = clamp(t, 0, 1);
    const c1 = 1.25;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }

  // Quadratic Bezier point & tangent
  function quadPt(p0, p1, p2, t) {
    const u = 1 - t;
    return {
      x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
      y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
    };
  }

  function quadTan(p0, p1, p2, t) {
    const dx = 2 * (1 - t) * (p1.x - p0.x) + 2 * t * (p2.x - p1.x);
    const dy = 2 * (1 - t) * (p1.y - p0.y) + 2 * t * (p2.y - p1.y);
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  }

  // ---------------------------------------------------------------------------
  // 2. Dynamic Branch Discovery (reads ALL branches defined in data/tree.yaml!)
  // ---------------------------------------------------------------------------
  const branchDefs = Array.from(document.querySelectorAll('.twig-label[data-branch]')).map((el) => {
    const id = el.getAttribute('data-branch');
    const side = el.getAttribute('data-side') === 'right' ? 'right' : 'left';
    const height = clamp(parseFloat(el.getAttribute('data-height')) || 0.6, 0.28, 0.90);
    const mode = el.getAttribute('data-mode') === 'panel' ? 'panel' : 'bough';
    const roots = el.getAttribute('data-roots') === 'true';
    const baseLabel = el.getAttribute('data-label') || el.textContent.trim();
    const textSpan = el.querySelector('.twig-text');

    const boughContainer = document.querySelector(`.bough-nodes[data-bough-for="${id}"]`);
    const nodeEls = boughContainer ? Array.from(boughContainer.querySelectorAll('.bough-node')) : [];
    const nodes = nodeEls.map((nodeEl, idx) => ({
      el: nodeEl,
      textEl: nodeEl.querySelector('.bough-node-text'),
      fullText: (nodeEl.getAttribute('data-full-text') || '').trim(),
      index: idx,
      hovered: false,
      lastTypedLen: -1,
    }));

    const panelEl = document.querySelector(`.branch-panel[data-panel="${id}"]`);

    return {
      id,
      side,
      height,
      mode,
      roots,
      baseLabel,
      twigEl: el,
      textSpan,
      boughContainer,
      nodes,
      panelEl,
      // Smooth 0..1 bough growth progress (driven independently per branch so
      // clicking back smoothly retracts the foliage tufts from tip to base!)
      growProgress: 0,
      boughGeom: null,
    };
  });

  const branchById = Object.fromEntries(branchDefs.map((b) => [b.id, b]));

  let activeBranchId = null;
  let hoveredBranchId = null;

  const camera = { x: 0, y: 0, targetX: 0, targetY: 0 };
  const backPill = document.getElementById('back-pill');

  function setBranch(nextId, updateHash = true) {
    // Clicking the already-active bough root label toggles cleanly back home
    if (nextId && nextId === activeBranchId) {
      nextId = null;
    }
    const validId = nextId && branchById[nextId] ? nextId : null;
    activeBranchId = validId;

    document.body.classList.toggle('view-home', !validId);
    document.body.classList.toggle('is-expanded', Boolean(validId));

    branchDefs.forEach((b) => {
      const isActive = b.id === validId;
      b.twigEl.setAttribute('aria-expanded', String(isActive));

      // natochi.cv signature: clicked bough label becomes underlined `updates.` / `travel.`
      const keepTwigVisible = isActive && b.mode === 'bough';
      b.twigEl.classList.toggle('is-active-bough', keepTwigVisible);
      if (b.textSpan) {
        b.textSpan.textContent = keepTwigVisible ? `${b.baseLabel}.` : b.baseLabel;
      }

      if (b.boughContainer) {
        b.boughContainer.classList.toggle('is-active', isActive);
        b.boughContainer.setAttribute('aria-hidden', String(!isActive));
      }

      if (b.panelEl) {
        b.panelEl.classList.toggle('is-active', isActive);
        b.panelEl.setAttribute('aria-hidden', String(!isActive));
      }
    });

    if (backPill) backPill.hidden = !validId;

    if (updateHash) {
      const targetHash = validId ? `#${validId}` : '';
      if (window.location.hash !== targetHash) {
        try {
          if (validId) history.pushState({ branch: validId }, '', `#${validId}`);
          else history.pushState({ branch: null }, '', window.location.pathname + window.location.search);
        } catch (_) {}
      }
    }

    updateCameraTarget();
  }

  function updateCameraTarget() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const active = activeBranchId ? branchById[activeBranchId] : null;

    if (!active) {
      camera.targetX = 0;
      camera.targetY = 0;
      return;
    }

    const isMobile = w < 900;

    if (active.mode === 'bough') {
      // natochi.cv `updates.` / `writing.` camera movement:
      // Pan UP & OUTWARD into open sky -> main tree shifts aside & downward!
      const count = Math.max(1, active.nodes.length);
      const liftFactor = count >= 4 ? 0.16 : 0.10;
      camera.targetY = h * liftFactor; // shifts tree DOWN so upper sky opens wide!

      if (active.side === 'right') {
        // Tree sits left (`~18-20%` of screen), open sky on the right for soaring bough
        camera.targetX = -(world.treeX - w * (isMobile ? 0.17 : 0.21));
      } else {
        // Tree sits right (`~76-78%` of screen), open sky on the left for soaring bough
        camera.targetX = w * (isMobile ? 0.82 : 0.77) - world.treeX;
      }
    } else {
      // `panel` mode (natochi.cv `me` style — shifts aside & lifts roots)
      if (active.side === 'right') {
        camera.targetX = -w * (isMobile ? 0.14 : 0.27);
      } else {
        camera.targetX = w * (isMobile ? 0.18 : 0.37);
      }
      camera.targetY = active.roots ? -h * 0.125 : 0;
    }
  }

  // Bind clicks & hover states
  branchDefs.forEach((b) => {
    b.twigEl.addEventListener('click', () => setBranch(b.id));
    b.twigEl.addEventListener('mouseenter', () => { hoveredBranchId = b.id; });
    b.twigEl.addEventListener('mouseleave', () => { if (hoveredBranchId === b.id) hoveredBranchId = null; });
    b.twigEl.addEventListener('focus', () => { hoveredBranchId = b.id; });
    b.twigEl.addEventListener('blur', () => { if (hoveredBranchId === b.id) hoveredBranchId = null; });

    b.nodes.forEach((node) => {
      node.el.addEventListener('mouseenter', () => { node.hovered = true; });
      node.el.addEventListener('mouseleave', () => { node.hovered = false; });
      node.el.addEventListener('focus', () => { node.hovered = true; });
      node.el.addEventListener('blur', () => { node.hovered = false; });
    });
  });

  document.querySelectorAll('[data-action="home"]').forEach((el) => {
    el.addEventListener('click', () => setBranch(null));
  });

  // Clicking empty sky/tree canvas while expanded smoothly retracts back home
  canvas.addEventListener('click', () => {
    if (activeBranchId) setBranch(null);
  });

  window.addEventListener('keydown', (e) => {
    if (activeBranchId && (e.key === 'Escape' || e.key === 'Backspace')) {
      if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
      e.preventDefault();
      setBranch(null);
    }
  });

  const syncFromHash = () => {
    const hashId = window.location.hash.replace(/^#/, '');
    const target = branchById[hashId] ? hashId : null;
    if (target !== activeBranchId) {
      setBranch(target, false);
    }
  };
  window.addEventListener('popstate', syncFromHash);
  window.addEventListener('hashchange', syncFromHash);

  // Smooth ink fade when stepping into Blowfish reader pages
  document.querySelectorAll('a[data-transition="blowfish"]').forEach((link) => {
    link.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      if (prefersReducedMotion) return;
      const href = link.getAttribute('href');
      if (!href) return;
      e.preventDefault();
      document.body.classList.add('is-exiting');
      setTimeout(() => { window.location.href = href; }, 190);
    });
  });

  window.addEventListener('pageshow', () => {
    document.body.classList.remove('is-exiting');
  });

  // ---------------------------------------------------------------------------
  // 3. Procedural Botanical World + Pre-Baked Stippled Foliage Tuft Sprites
  // ---------------------------------------------------------------------------
  const artCanvas = document.createElement('canvas');
  const artCtx = artCanvas.getContext('2d');

  const treeCanvas = document.createElement('canvas');
  const treeCtx = treeCanvas.getContext('2d');

  // Pool of 6 varied stippled foliage tuft sprites (exact same woodcut style as main tree!)
  let tuftSprites = [];

  let viewW = window.innerWidth;
  let viewH = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  const world = {
    treeX: 0,
    groundY: 0,
    treeH: 0,
    treeSpriteW: 0,
    treeSpriteH: 0,
    treeOriginX: 0,
    treeOriginY: 0,
    twigs: {},
    stars: [],
    fireflies: [],
    grass: [],
    flowers: [],
    roots: [],
  };

  function canopyRadiusAt(t, side) {
    const env = Math.sin(clamp((t - 0.25) / 0.75, 0.05, 0.95) * Math.PI);
    const asym = side === 'left' ? 0.145 : 0.125;
    return 0.05 + env * asym;
  }

  function bakeTuftSprites() {
    tuftSprites = [];
    const baseSize = 112;
    for (let s = 0; s < 6; s++) {
      const rand = mulberry32(8001 + s * 997);
      const c = document.createElement('canvas');
      c.width = Math.ceil(baseSize * dpr);
      c.height = Math.ceil(baseSize * dpr);
      const ctx = c.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const cx = baseSize * 0.5;
      const cy = baseSize * 0.5;
      ctx.fillStyle = '#ffffff';

      // Build 3-4 overlapping irregular sub-lobes per tuft for feathery botanical shape
      const subCount = 3 + (s % 2);
      for (let k = 0; k < subCount; k++) {
        const offAng = (k / subCount) * Math.PI * 2 + rand() * 0.8;
        const offR = k === 0 ? 0 : 7 + rand() * 9;
        const lx = cx + Math.cos(offAng) * offR;
        const ly = cy + Math.sin(offAng) * offR * 0.82;
        const radX = 16 + rand() * 11;
        const radY = 14 + rand() * 9;

        const dabs = 95;
        for (let i = 0; i < dabs; i++) {
          const ang = rand() * Math.PI * 2;
          const dist = Math.pow(rand(), 0.58);
          const jitter = 0.76 + rand() * 0.48;
          const px = lx + Math.cos(ang) * radX * dist * jitter;
          const py = ly + Math.sin(ang) * radY * dist * jitter;
          const sz = (1.5 + rand() * 3.4) * (1.1 - dist * 0.38);

          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(rand() * Math.PI);
          ctx.globalAlpha = dist > 0.82 ? 0.52 + rand() * 0.48 : 0.85 + rand() * 0.15;
          ctx.beginPath();
          ctx.ellipse(0, 0, sz * (0.95 + rand() * 0.65), sz * (0.45 + rand() * 0.42), 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      // Tiny organic sky pinpricks inside the tuft (matches main tree airiness!)
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      for (let i = 0; i < 16; i++) {
        const ang = rand() * Math.PI * 2;
        const d = rand() * 18;
        ctx.globalAlpha = 0.45 + rand() * 0.45;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(ang) * d, cy + Math.sin(ang) * d * 0.85, 0.9 + rand() * 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Delicate outer ink flecks
      for (let i = 0; i < 18; i++) {
        const ang = rand() * Math.PI * 2;
        const d = 24 + rand() * 14;
        ctx.globalAlpha = 0.45 + rand() * 0.45;
        ctx.fillRect(cx + Math.cos(ang) * d, cy + Math.sin(ang) * d * 0.85, 1.4, 1.4);
      }
      ctx.globalAlpha = 1;
      tuftSprites.push({ canvas: c, size: baseSize });
    }
  }

  // Compute each `mode: bough` branch's arching spine curve, foliage clusters & label anchors!
  function buildBoughGeometry(b) {
    const twig = world.twigs[b.id];
    if (!twig) return null;

    const dir = twig.dir; // +1 right, -1 left
    const count = Math.max(1, b.nodes.length);
    const isMobile = viewW < 900;

    // Predict settled camera position for this bough so we guarantee the entire
    // arching bough + all foliage tufts + labels stay comfortably inside the sky!
    const liftFactor = count >= 4 ? 0.16 : 0.10;
    const camY = viewH * liftFactor;
    const camX = dir === 1
      ? -(world.treeX - viewW * (isMobile ? 0.17 : 0.21))
      : viewW * (isMobile ? 0.82 : 0.77) - world.treeX;

    // Origin sits right at the root of the clicked twig inside the main canopy
    const p0 = {
      x: twig.startX - dir * 8,
      y: twig.startY + 4,
    };

    // How much open horizontal & vertical sky exists on the settled screen?
    const p0ScreenX = p0.x + camX;
    const p0ScreenY = p0.y + camY;

    const availX = dir === 1
      ? Math.max(180, viewW - p0ScreenX - (isMobile ? 85 : 190))
      : Math.max(180, p0ScreenX - (isMobile ? 85 : 190));

    // Scale bough length naturally with number of items (intimate for 2-3, soaring for 4-8!)
    const desiredSpanX = clamp(150 + count * (isMobile ? 42 : 76), 190, Math.min(availX, 680));
    const desiredRiseY = clamp(110 + count * (isMobile ? 28 : 44), 125, Math.max(130, p0ScreenY - 95));

    const p2 = {
      x: p0.x + dir * desiredSpanX,
      y: p0.y - desiredRiseY,
    };

    // Convex soaring arch (rises steeply from canopy, curves gracefully horizontal near tip!)
    const p1 = {
      x: p0.x + dir * desiredSpanX * 0.44,
      y: p0.y - desiredRiseY * 0.88,
    };

    const rand = mulberry32(b.id.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 17));

    // Base foliage tuft bridging the main canopy into the first menu node (just like natochi!)
    const tufts = [];
    const basePt = quadPt(p0, p1, p2, 0.16);
    tufts.push({
      t: 0.16,
      x: basePt.x - dir * 4,
      y: basePt.y - 6,
      scale: isMobile ? 0.78 : 1.04,
      rot: (rand() - 0.5) * 0.8,
      spriteIdx: Math.floor(rand() * tuftSprites.length),
    });

    // Place each clickable submenu/post node sequentially along the arching spine!
    const nodeSpecs = [];
    const tStart = count === 1 ? 0.68 : 0.27;
    const tEnd = 0.95;

    for (let i = 0; i < count; i++) {
      const frac = count === 1 ? 1 : i / (count - 1);
      const t = tStart + frac * (tEnd - tStart);
      const pt = quadPt(p0, p1, p2, t);
      const tan = quadTan(p0, p1, p2, t);

      // Lush, fuller stippled foliage cluster (almost kissing neighbors like natochi.cv!)
      const tuftScale = (isMobile ? 0.78 : 1.14) * (0.88 + rand() * 0.24) * (i === count - 1 ? 0.84 : 1);
      const tuftOffset = (i % 2 === 0 ? -1 : 1) * (5 + rand() * 6);
      const nx = -tan.y * dir;
      const ny = tan.x * dir;
      const tuftX = pt.x + nx * tuftOffset;
      const tuftY = pt.y + ny * tuftOffset;

      tufts.push({
        t,
        x: tuftX,
        y: tuftY,
        scale: tuftScale,
        rot: (rand() - 0.5) * 1.4,
        spriteIdx: (i + 1) % tuftSprites.length,
      });

      // Add a smaller secondary leaf puff halfway to the previous cluster for lush organic fullness
      if (i > 0) {
        const midT = (t + (tStart + ((i - 1) / (count - 1)) * (tEnd - tStart))) * 0.5;
        const mPt = quadPt(p0, p1, p2, midT);
        tufts.push({
          t: midT,
          x: mPt.x + (rand() - 0.5) * 12,
          y: mPt.y + (rand() - 0.5) * 10 - 3,
          scale: (isMobile ? 0.50 : 0.72) * (0.85 + rand() * 0.3),
          rot: (rand() - 0.5) * 1.6,
          spriteIdx: (i + 3) % tuftSprites.length,
        });
      }

      // Compute clean, non-overlapping sub-twig direction & label alignment!
      // On flatter upper-arc segments, drop deeper underneath (or rise clearly above)
      // so labels never touch the next foliage tuft along the curve!
      let sx, sy, align;
      const subLen = (isMobile ? 26 : 32) + tuftScale * 22;

      if (i === count - 1) {
        // Tip node extends cleanly past the bough tip
        sx = pt.x + dir * (subLen * 0.96);
        sy = pt.y - 8;
        align = dir === 1 ? 'left' : 'right';
      } else if (t > 0.66 && i % 2 === 0) {
        // Upper flat arch -> bloom clearly ABOVE the foliage tuft (like `apr 22` on natochi.cv!)
        sx = tuftX + dir * 2;
        sy = tuftY - (isMobile ? 42 : 52);
        align = 'above';
      } else if (t > 0.66) {
        // Upper flat arch -> drop clearly BELOW the foliage tuft (never collides with next tuft!)
        sx = tuftX + dir * 10;
        sy = tuftY + (isMobile ? 42 : 50);
        align = 'below';
      } else {
        // Steep climbing arc -> clean outward-lower placement (huge open sky!)
        sx = tuftX + dir * (subLen * 1.05);
        sy = tuftY + 18;
        align = dir === 1 ? 'left' : 'right';
      }

      nodeSpecs.push({
        index: i,
        t,
        anchorX: pt.x,
        anchorY: pt.y,
        tipX: sx,
        tipY: sy,
        align,
      });
    }

    // Gentle de-collision pass for same-side labels so adjacent titles always breathe!
    const minSepY = isMobile ? 34 : 40;
    for (let i = 1; i < nodeSpecs.length; i++) {
      const prev = nodeSpecs[i - 1];
      const curr = nodeSpecs[i];
      if (prev.align === curr.align && (curr.align === 'left' || curr.align === 'right')) {
        if (Math.abs(curr.tipY - prev.tipY) < minSepY && Math.abs(curr.tipX - prev.tipX) < 160) {
          curr.tipY = prev.tipY - minSepY;
        }
      }
    }

    return { p0, p1, p2, dir, tufts, nodeSpecs };
  }

  function generateWorldGeometry() {
    const rand = mulberry32(11022026);
    viewW = window.innerWidth;
    viewH = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    const isNarrow = viewW < 760;
    world.treeX = viewW * (isNarrow ? 0.5 : 0.39);
    world.groundY = viewH * 0.996;
    world.treeH = Math.min(viewH * 0.81, viewW * (isNarrow ? 1.15 : 0.78));

    // Pre-bake main tree + stippled foliage tuft sprites
    const spriteW = Math.ceil(world.treeH * 0.78);
    const spriteH = Math.ceil(world.treeH * 1.14);
    treeCanvas.width = Math.ceil(spriteW * dpr);
    treeCanvas.height = Math.ceil(spriteH * dpr);
    world.treeSpriteW = spriteW;
    world.treeSpriteH = spriteH;
    world.treeOriginX = spriteW * 0.5;
    world.treeOriginY = spriteH * 0.94;

    treeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    treeCtx.clearRect(0, 0, spriteW, spriteH);
    bakeBotanicalTree(treeCtx, world.treeOriginX, world.treeOriginY, world.treeH, rand);
    bakeTuftSprites();

    // Compute root twig coordinates for EVERY branch in data/tree.yaml
    const H = world.treeH;
    const tx = world.treeX;
    const gy = world.groundY;
    const twigReach = clamp(viewW * 0.052, 34, 64);

    world.twigs = {};
    branchDefs.forEach((b, idx) => {
      const dir = b.side === 'left' ? -1 : 1;
      const edgeOffset = canopyRadiusAt(b.height, b.side) * H * 0.72;
      const startX = tx + dir * edgeOffset;
      const startY = gy - H * b.height;
      const reach = twigReach * (1.0 + (idx % 2) * 0.12);
      const slopeY = dir === -1 ? -H * 0.012 : -H * 0.018;
      world.twigs[b.id] = {
        startX,
        startY,
        endX: startX + dir * reach,
        endY: startY + slopeY,
        side: b.side,
        dir,
      };
    });

    // Build soaring bough geometry for every `mode: bough` branch!
    branchDefs.forEach((b) => {
      b.boughGeom = b.mode === 'bough' ? buildBoughGeometry(b) : null;
    });

    // Underground root branches (for `roots: true` panels like `me`)
    world.roots = [];
    const buildRoot = (x, y, angle, len, width, depth) => {
      if (depth <= 0 || len < 8) return;
      const midAngle = angle + (rand() - 0.5) * 0.32;
      const cx = x + Math.cos(midAngle) * len * 0.52;
      const cy = y + Math.sin(midAngle) * len * 0.52;
      const ex = x + Math.cos(angle) * len;
      const ey = y + Math.sin(angle) * len;
      world.roots.push({ x, y, cx, cy, ex, ey, width });

      const count = depth === 4 ? 3 : 2;
      for (let i = 0; i < count; i++) {
        const spread = (i - (count - 1) / 2) * (0.48 + rand() * 0.25) + (rand() - 0.5) * 0.2;
        buildRoot(ex, ey, angle + spread, len * (0.62 + rand() * 0.2), width * 0.65, depth - 1);
      }
    };
    buildRoot(tx, gy - 2, Math.PI * 0.5 - 0.38, H * 0.075, 4.2, 4);
    buildRoot(tx, gy - 2, Math.PI * 0.5 + 0.34, H * 0.08, 4.4, 4);
    buildRoot(tx, gy - 1, Math.PI * 0.5 + 0.04, H * 0.068, 3.6, 3);

    // Wide starry sky (covers upward & sideways camera pans!)
    world.stars = [];
    const starCount = Math.round((viewW * viewH) / 6200);
    for (let i = 0; i < starCount; i++) {
      world.stars.push({
        x: (rand() * 2.2 - 0.6) * viewW,
        y: (rand() * 1.4 - 0.35) * viewH,
        r: rand() < 0.82 ? 0.6 + rand() * 0.6 : 1.1 + rand() * 0.7,
        alpha: 0.14 + rand() * 0.45,
        phase: rand() * Math.PI * 2,
        speed: 0.4 + rand() * 1.1,
      });
    }

    // Subtle drifting fireflies
    world.fireflies = [];
    for (let i = 0; i < 10; i++) {
      world.fireflies.push({
        baseX: tx + (rand() - 0.5) * viewW * 1.1,
        baseY: viewH * (0.12 + rand() * 0.72),
        ampX: 14 + rand() * 28,
        ampY: 10 + rand() * 20,
        phase: rand() * Math.PI * 2,
        speed: 0.18 + rand() * 0.28,
        r: 1.1 + rand() * 1.2,
      });
    }

    // Meadow grass & wildflowers spanning wide panning horizon
    world.grass = [];
    world.flowers = [];
    const spanMin = -viewW * 0.6;
    const spanMax = viewW * 1.6;
    const grassCount = Math.round((spanMax - spanMin) * 0.54);

    for (let i = 0; i < grassCount; i++) {
      const gx = spanMin + rand() * (spanMax - spanMin);
      const distTree = Math.abs(gx - tx) / (viewW * 0.42);
      const clump = Math.max(0.32, 1.0 - distTree * 0.42) + Math.sin(gx * 0.022) * 0.25;
      const height = (10 + rand() * 34) * Math.max(0.45, clump);
      world.grass.push({
        x: gx,
        h: height,
        lean: (rand() - 0.5) * 14,
        w: 0.7 + rand() * 1.1,
        phase: rand() * Math.PI * 2,
      });
    }

    const flowerCount = Math.round((spanMax - spanMin) / 36);
    for (let i = 0; i < flowerCount; i++) {
      const fx = spanMin + rand() * (spanMax - spanMin);
      const distTree = Math.abs(fx - tx) / (viewW * 0.45);
      if (rand() > 0.78 && distTree > 0.6) continue;
      const h = 28 + rand() * 74;
      const kind = rand() < 0.42 ? 'umbel' : rand() < 0.76 ? 'bell' : 'seed';
      world.flowers.push({
        x: fx,
        h,
        lean: (rand() - 0.5) * 20,
        kind,
        size: 3 + rand() * 5.2,
        phase: rand() * Math.PI * 2,
      });
    }

    updateCameraTarget();
    positionDOMOverlays();
  }

  function bakeBotanicalTree(ctx, cx, baseY, H, rand) {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';

    const trunkTopY = baseY - H * 0.89;
    const baseW = H * 0.021;
    const segs = 28;

    for (let i = 0; i < segs; i++) {
      const t0 = i / segs;
      const t1 = (i + 1) / segs;
      const y0 = baseY - t0 * (baseY - trunkTopY);
      const y1 = baseY - t1 * (baseY - trunkTopY);
      const sway0 = Math.sin(t0 * 4.2) * H * 0.0055;
      const sway1 = Math.sin(t1 * 4.2) * H * 0.0055;
      const w0 = baseW * (1 - t0 * 0.78) + (t0 < 0.08 ? (0.08 - t0) * H * 0.06 : 0);
      const w1 = baseW * (1 - t1 * 0.78);

      ctx.beginPath();
      ctx.moveTo(cx + sway0 - w0 * 0.5, y0);
      ctx.lineTo(cx + sway0 + w0 * 0.5, y0);
      ctx.lineTo(cx + sway1 + w1 * 0.5, y1);
      ctx.lineTo(cx + sway1 - w1 * 0.5, y1);
      ctx.closePath();
      ctx.fill();
    }

    const limbs = [
      { t: 0.36, len: 0.14, ang: -2.42 },
      { t: 0.42, len: 0.15, ang: -0.72 },
      { t: 0.53, len: 0.18, ang: -2.35 },
      { t: 0.60, len: 0.17, ang: -0.82 },
      { t: 0.72, len: 0.13, ang: -2.28 },
      { t: 0.79, len: 0.12, ang: -0.88 },
    ];
    limbs.forEach((b) => {
      const sy = baseY - b.t * H;
      const sx = cx + Math.sin(b.t * 4.2) * H * 0.0055;
      const ex = sx + Math.cos(b.ang) * H * b.len;
      const ey = sy + Math.sin(b.ang) * H * b.len;
      ctx.lineWidth = Math.max(1.5, H * 0.0065 * (1 - b.t * 0.45));
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo((sx + ex) * 0.5, (sy + ey) * 0.5 + H * 0.015, ex, ey);
      ctx.stroke();
    });

    const lobes = [
      [0.97, -0.022, 0.032, 0.038],
      [0.92, -0.004, 0.048, 0.044],
      [0.88, -0.052, 0.056, 0.044],
      [0.85,  0.046, 0.050, 0.042],
      [0.80, -0.095, 0.068, 0.048],
      [0.77,  0.072, 0.058, 0.046],
      [0.74, -0.030, 0.064, 0.048],
      [0.71,  0.112, 0.056, 0.044],
      [0.69, -0.132, 0.070, 0.050],
      [0.63, -0.075, 0.076, 0.052],
      [0.62,  0.088, 0.072, 0.050],
      [0.57, -0.155, 0.064, 0.048],
      [0.56,  0.132, 0.058, 0.044],
      [0.52, -0.098, 0.072, 0.050],
      [0.51,  0.064, 0.068, 0.048],
      [0.45, -0.128, 0.062, 0.045],
      [0.44,  0.096, 0.064, 0.046],
      [0.40, -0.058, 0.060, 0.044],
      [0.37,  0.048, 0.056, 0.042],
      [0.33, -0.082, 0.046, 0.034],
      [0.30,  0.032, 0.042, 0.032],
    ];

    lobes.forEach(([ny, nx, rx, ry]) => {
      const lx = cx + nx * H;
      const ly = baseY - ny * H;
      const radX = rx * H;
      const radY = ry * H;
      const dabs = Math.round((radX * radY) / 11.5);

      for (let i = 0; i < dabs; i++) {
        const ang = rand() * Math.PI * 2;
        const dist = Math.pow(rand(), 0.58);
        const jitter = 0.78 + rand() * 0.44;
        const px = lx + Math.cos(ang) * radX * dist * jitter;
        const py = ly + Math.sin(ang) * radY * dist * jitter;
        const size = (1.35 + rand() * 3.8) * (1.1 - dist * 0.42) * (H / 560);

        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rand() * Math.PI);
        ctx.globalAlpha = dist > 0.84 ? 0.52 + rand() * 0.48 : 0.84 + rand() * 0.16;
        ctx.beginPath();
        ctx.ellipse(0, 0, size * (0.95 + rand() * 0.65), size * (0.42 + rand() * 0.42), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    });

    const gaps = [
      { ny: 0.84, nx:  0.004, rx: 0.022, ry: 0.036, tilt: -0.25 },
      { ny: 0.75, nx: -0.058, rx: 0.028, ry: 0.018, tilt:  0.35 },
      { ny: 0.68, nx:  0.038, rx: 0.030, ry: 0.020, tilt: -0.30 },
      { ny: 0.60, nx: -0.018, rx: 0.024, ry: 0.034, tilt:  0.18 },
      { ny: 0.53, nx:  0.026, rx: 0.032, ry: 0.018, tilt: -0.22 },
      { ny: 0.48, nx: -0.052, rx: 0.026, ry: 0.016, tilt:  0.40 },
      { ny: 0.39, nx:  0.008, rx: 0.022, ry: 0.024, tilt: -0.15 },
    ];
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    gaps.forEach((g) => {
      const hx = cx + g.nx * H;
      const hy = baseY - g.ny * H;
      const radX = g.rx * H;
      const radY = g.ry * H;
      for (let i = 0; i < 48; i++) {
        const ang = rand() * Math.PI * 2;
        const d = Math.pow(rand(), 0.65);
        const rxLocal = Math.cos(ang) * radX * d * (0.7 + rand() * 0.6);
        const ryLocal = Math.sin(ang) * radY * d * (0.7 + rand() * 0.6);
        const px = hx + rxLocal * Math.cos(g.tilt) - ryLocal * Math.sin(g.tilt);
        const py = hy + rxLocal * Math.sin(g.tilt) + ryLocal * Math.cos(g.tilt);
        const sw = (1.6 + rand() * 3.4) * (H / 560);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rand() * Math.PI);
        ctx.globalAlpha = 0.55 + rand() * 0.45;
        ctx.beginPath();
        ctx.ellipse(0, 0, sw * 1.25, sw * 0.52, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    });
    for (let i = 0; i < 220; i++) {
      const lobe = lobes[Math.floor(rand() * lobes.length)];
      const lx = cx + lobe[1] * H;
      const ly = baseY - lobe[0] * H;
      const ang = rand() * Math.PI * 2;
      const d = rand() * 0.85;
      const px = lx + Math.cos(ang) * lobe[2] * H * d;
      const py = ly + Math.sin(ang) * lobe[3] * H * d;
      ctx.globalAlpha = 0.45 + rand() * 0.45;
      ctx.beginPath();
      ctx.arc(px, py, (0.9 + rand() * 1.9) * (H / 560), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.86)';
    ctx.lineWidth = Math.max(1.8, H * 0.0075);
    ctx.beginPath();
    ctx.moveTo(cx, baseY - H * 0.30);
    ctx.quadraticCurveTo(cx + H * 0.006, baseY - H * 0.60, cx - H * 0.003, baseY - H * 0.87);
    ctx.stroke();

    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 14; i++) {
      const by = baseY - (0.04 + rand() * 0.28) * H;
      const bx = cx + (rand() - 0.5) * baseW * 0.7;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + (rand() - 0.5) * 1.2, by - (8 + rand() * 18));
      ctx.stroke();
    }
    ctx.restore();

    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 120; i++) {
      const lobe = lobes[Math.floor(rand() * lobes.length)];
      const lx = cx + lobe[1] * H;
      const ly = baseY - lobe[0] * H;
      const ang = rand() * Math.PI * 2;
      const dist = 1.0 + rand() * 0.28;
      const px = lx + Math.cos(ang) * lobe[2] * H * dist;
      const py = ly + Math.sin(ang) * lobe[3] * H * dist;
      ctx.globalAlpha = 0.4 + rand() * 0.45;
      ctx.fillRect(px, py, 1.3 + rand() * 1.4, 1.3 + rand() * 1.4);
    }
    ctx.globalAlpha = 1;
  }

  // Sync root twig labels AND blooming bough node labels (with progressive typewriter reveal!)
  function positionDOMOverlays() {
    branchDefs.forEach((b) => {
      const twig = world.twigs[b.id];
      if (twig) {
        const sx = twig.endX + camera.x;
        const sy = twig.endY + camera.y;
        const pad = 10;
        const x = twig.side === 'left'
          ? Math.max(96, sx - pad)
          : Math.min(viewW - 106, sx + pad);
        const y = clamp(sy, 48, viewH - 76);
        b.twigEl.style.left = `${x.toFixed(1)}px`;
        b.twigEl.style.top = `${y.toFixed(1)}px`;
      }

      // Sync each blooming node along soaring boughs!
      if (b.mode === 'bough' && b.boughGeom) {
        const g = b.growProgress;
        const geom = b.boughGeom;

        b.nodes.forEach((node, idx) => {
          const spec = geom.nodeSpecs[idx];
          if (!spec) return;

          // Position node cleanly right at the end of its sub-twig
          const pad = spec.align === 'left' ? 7 : spec.align === 'right' ? -7 : 0;
          const padY = spec.align === 'above' ? -5 : spec.align === 'below' ? 5 : 0;
          const screenX = clamp(spec.tipX + camera.x + pad, 20, viewW - 20);
          const screenY = clamp(spec.tipY + camera.y + padY, 44, viewH - 68);

          node.el.style.left = `${screenX.toFixed(1)}px`;
          node.el.style.top = `${screenY.toFixed(1)}px`;
          node.el.classList.remove('align-left', 'align-right', 'align-above', 'align-below');
          node.el.classList.add(`align-${spec.align}`);

          // Progressive typewriter reveal as the bough spine passes this node!
          // (Matches natochi.cv mid-expansion where `"apr 22"` types out `"a"` -> `"apr 22"`)
          const revealStart = spec.t - 0.02;
          const typeProgress = clamp((g - revealStart) / 0.14, 0, 1);
          const visible = typeProgress > 0.04;
          node.el.classList.toggle('is-visible', visible);

          if (node.textEl) {
            const chars = visible ? Math.max(1, Math.ceil(node.fullText.length * typeProgress)) : 0;
            if (chars !== node.lastTypedLen) {
              node.textEl.textContent = node.fullText.slice(0, chars);
              node.lastTypedLen = chars;
            }
          }
        });
      }
    });
  }

  // Draw a soaring natochi.cv-style arching bough with blooming stippled foliage tufts!
  function drawSoaringBough(b, timeSec) {
    const geom = b.boughGeom;
    const g = b.growProgress;
    if (!geom || g <= 0.004) return;

    const { p0, p1, p2, dir, tufts, nodeSpecs } = geom;

    artCtx.save();
    artCtx.strokeStyle = '#ffffff';
    artCtx.fillStyle = '#ffffff';
    artCtx.lineCap = 'round';

    // 1. Draw the arching woody spine progressively from t=0 up to t=min(1, g)
    const spineG = Math.min(1, g);
    const steps = 40;
    const maxStep = Math.max(1, Math.floor(spineG * steps));
    for (let s = 0; s < maxStep; s++) {
      const t0 = s / steps;
      const t1 = Math.min(spineG, (s + 1) / steps);
      const a = quadPt(p0, p1, p2, t0);
      const c = quadPt(p0, p1, p2, t1);
      const kinkA = Math.sin(t0 * 17) * 2.2 * t0;
      const kinkC = Math.sin(t1 * 17) * 2.2 * t1;
      const swayA = (prefersReducedMotion ? 0 : Math.sin(timeSec * 0.9 + t0 * 3) * t0 * 2.2) + kinkA;
      const swayC = (prefersReducedMotion ? 0 : Math.sin(timeSec * 0.9 + t1 * 3) * t1 * 2.2) + kinkC;

      artCtx.globalAlpha = 0.94;
      artCtx.lineWidth = Math.max(1.3, 3.6 * (1 - t0 * 0.62));
      artCtx.beginPath();
      artCtx.moveTo(a.x, a.y + swayA);
      artCtx.lineTo(c.x, c.y + swayC);
      artCtx.stroke();
    }

    // Small sprouting terminal bud at the growing tip while animating!
    if (spineG < 0.98) {
      const tip = quadPt(p0, p1, p2, spineG);
      const tan = quadTan(p0, p1, p2, spineG);
      artCtx.globalAlpha = 0.88;
      artCtx.lineWidth = 1.3;
      artCtx.beginPath();
      artCtx.moveTo(tip.x, tip.y);
      artCtx.lineTo(tip.x + tan.x * 16, tip.y + tan.y * 16);
      artCtx.stroke();
    }

    // 2. Bloom stippled foliage tufts sequentially along the bough spine!
    for (let i = 0; i < tufts.length; i++) {
      const tf = tufts[i];
      const localP = clamp((g - (tf.t - 0.06)) / 0.17, 0, 1);
      if (localP <= 0.01) continue;

      const bloom = easeOutBack(localP);
      const sprite = tuftSprites[tf.spriteIdx % tuftSprites.length];
      if (!sprite) continue;

      const drawSize = sprite.size * tf.scale * bloom;
      const sway = prefersReducedMotion ? 0 : Math.sin(timeSec * 0.9 + tf.t * 3) * tf.t * 2.2;

      artCtx.save();
      artCtx.translate(tf.x, tf.y + sway);
      artCtx.rotate(tf.rot + (1 - localP) * 0.25 * dir);
      artCtx.globalAlpha = Math.min(0.96, localP * 1.15);
      artCtx.drawImage(sprite.canvas, -drawSize * 0.5, -drawSize * 0.5, drawSize, drawSize);
      artCtx.restore();
    }

    // 3. Draw crisp tiny sub-twigs connecting each foliage tuft to its text label!
    for (let i = 0; i < nodeSpecs.length; i++) {
      const spec = nodeSpecs[i];
      const node = b.nodes[i];
      const twigP = easeOutCubic(clamp((g - (spec.t - 0.03)) / 0.12, 0, 1));
      if (twigP <= 0.01) continue;

      const sway = prefersReducedMotion ? 0 : Math.sin(timeSec * 0.9 + spec.t * 3) * spec.t * 2.2;
      const isHot = node && node.hovered;
      const endX = spec.anchorX + (spec.tipX - spec.anchorX) * twigP;
      const endY = spec.anchorY + sway + (spec.tipY - spec.anchorY) * twigP;

      artCtx.save();
      artCtx.strokeStyle = '#ffffff';
      artCtx.fillStyle = '#ffffff';
      artCtx.globalAlpha = isHot ? 1.0 : 0.84;
      artCtx.lineWidth = isHot ? 1.75 : 1.25;
      artCtx.beginPath();
      artCtx.moveTo(spec.anchorX, spec.anchorY + sway);
      artCtx.lineTo(endX, endY);
      artCtx.stroke();

      // Tiny leaf bud at tip on hover (or delicate terminal dot on last node)
      if (isHot || i === nodeSpecs.length - 1) {
        artCtx.beginPath();
        artCtx.arc(endX, endY, isHot ? 2.3 : 1.5, 0, Math.PI * 2);
        artCtx.fill();
      }
      artCtx.restore();
    }

    artCtx.restore();
  }

  // Render live 2D ink scene
  function renderInkScene(timeSec) {
    const w = viewW;
    const h = viewH;
    artCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    artCtx.clearRect(0, 0, w, h);

    // 1. Stars (gentle parallax)
    const starParallaxX = camera.x * 0.28;
    const starParallaxY = camera.y * 0.25;
    artCtx.fillStyle = '#ffffff';
    for (let i = 0; i < world.stars.length; i++) {
      const s = world.stars[i];
      const sx = s.x + starParallaxX;
      const sy = s.y + starParallaxY;
      if (sx < -4 || sx > w + 4 || sy < -4 || sy > h + 4) continue;
      const twinkle = prefersReducedMotion ? 1 : 0.72 + 0.28 * Math.sin(timeSec * s.speed + s.phase);
      artCtx.globalAlpha = s.alpha * twinkle;
      artCtx.fillRect(sx, sy, s.r, s.r);
    }

    artCtx.save();
    artCtx.translate(camera.x, camera.y);

    // 2. Drifting fireflies
    for (let i = 0; i < world.fireflies.length; i++) {
      const f = world.fireflies[i];
      const t = prefersReducedMotion ? 0 : timeSec * f.speed + f.phase;
      const fx = f.baseX + Math.sin(t) * f.ampX;
      const fy = f.baseY + Math.cos(t * 0.83) * f.ampY;
      const glow = 0.28 + 0.45 * (0.5 + 0.5 * Math.sin(t * 2.1));
      artCtx.globalAlpha = glow;
      artCtx.beginPath();
      artCtx.arc(fx, fy, f.r, 0, Math.PI * 2);
      artCtx.fill();
    }

    // 3. Pre-baked stippled botanical main tree
    artCtx.globalAlpha = 0.96;
    artCtx.drawImage(
      treeCanvas,
      world.treeX - world.treeOriginX,
      world.groundY - world.treeOriginY,
      world.treeSpriteW,
      world.treeSpriteH
    );

    // 4. Root twigs (active bough twig stays crisp beside underlined `label.`; others fade)
    const otherTwigFade = activeBranchId ? Math.max(0.08, 1 - (Math.abs(camera.x) + Math.abs(camera.y)) / (viewW * 0.12)) : 1;
    branchDefs.forEach((b) => {
      const twig = world.twigs[b.id];
      if (!twig) return;

      const isActiveBough = activeBranchId === b.id && b.mode === 'bough';
      const isHot = hoveredBranchId === b.id && !activeBranchId;
      const sway = prefersReducedMotion ? 0 : Math.sin(timeSec * 1.1 + twig.startY * 0.02) * 1.2;

      artCtx.save();
      artCtx.strokeStyle = '#ffffff';
      artCtx.fillStyle = '#ffffff';
      artCtx.globalAlpha = isActiveBough ? 0.94 : (isHot ? 1.0 : 0.78) * otherTwigFade;
      artCtx.lineWidth = isActiveBough || isHot ? 1.7 : 1.35;
      artCtx.lineCap = 'round';

      const mx = (twig.startX + twig.endX) * 0.5;
      const my = (twig.startY + twig.endY) * 0.5 - 2.5 + sway * 0.5;
      artCtx.beginPath();
      artCtx.moveTo(twig.startX, twig.startY);
      artCtx.quadraticCurveTo(mx, my, twig.endX, twig.endY + sway);
      artCtx.stroke();

      // Tiny resting bud along the base twig
      const bx = twig.startX + (twig.endX - twig.startX) * 0.48;
      const by = twig.startY + (twig.endY - twig.startY) * 0.48 - 1.5;
      artCtx.lineWidth = 1.1;
      artCtx.beginPath();
      artCtx.moveTo(bx, by);
      artCtx.lineTo(bx + twig.dir * 5, by - 5);
      artCtx.stroke();

      if (isHot) {
        artCtx.beginPath();
        artCtx.arc(twig.endX, twig.endY + sway, 2.2, 0, Math.PI * 2);
        artCtx.fill();
      }
      artCtx.restore();
    });

    // 5. Soaring foliage boughs (draws any currently expanding or retracting bough!)
    branchDefs.forEach((b) => {
      if (b.mode === 'bough' && b.growProgress > 0.004) {
        drawSoaringBough(b, timeSec);
      }
    });

    // 6. Underground roots (revealed when `roots: true` panel lifts the horizon)
    const rootAlpha = clamp(-camera.y / (viewH * 0.08), 0, 1);
    if (rootAlpha > 0.01) {
      artCtx.save();
      artCtx.strokeStyle = '#ffffff';
      artCtx.globalAlpha = rootAlpha * 0.35;
      artCtx.lineWidth = 1;
      artCtx.setLineDash([3, 5]);
      artCtx.beginPath();
      artCtx.moveTo(-viewW * 0.6, world.groundY + 1);
      artCtx.lineTo(viewW * 1.6, world.groundY + 1);
      artCtx.stroke();
      artCtx.setLineDash([]);

      artCtx.globalAlpha = rootAlpha * 0.86;
      artCtx.lineCap = 'round';
      for (let i = 0; i < world.roots.length; i++) {
        const r = world.roots[i];
        artCtx.lineWidth = r.width;
        artCtx.beginPath();
        artCtx.moveTo(r.x, r.y);
        artCtx.quadraticCurveTo(r.cx, r.cy, r.ex, r.ey);
        artCtx.stroke();
      }
      artCtx.restore();
    }

    // 7. Swaying meadow grass & wildflowers along the horizon (with screen-space music clearing)
    const windBase = prefersReducedMotion ? 0 : timeSec * 0.9;
    const screenPocketX = w - 165;
    artCtx.strokeStyle = '#ffffff';
    artCtx.fillStyle = '#ffffff';
    artCtx.lineCap = 'round';

    artCtx.globalAlpha = 0.92;
    for (let i = 0; i < world.grass.length; i++) {
      const g = world.grass[i];
      const screenX = g.x + camera.x;
      if (screenX < -30 || screenX > w + 30) continue;
      if (world.groundY + camera.y - g.h > h + 20) continue;
      const distPocket = Math.abs(screenX - screenPocketX);
      const screenDamp = distPocket < 170 ? 0.25 + 0.75 * Math.pow(distPocket / 170, 2) : 1;
      const gh = g.h * screenDamp;
      const sway = prefersReducedMotion ? 0 : Math.sin(windBase + g.phase) * (gh * 0.09);
      artCtx.lineWidth = g.w;
      artCtx.beginPath();
      artCtx.moveTo(g.x, world.groundY + 4);
      artCtx.quadraticCurveTo(
        g.x + g.lean * 0.45 + sway * 0.5,
        world.groundY - gh * 0.55,
        g.x + g.lean + sway,
        world.groundY - gh
      );
      artCtx.stroke();
    }

    for (let i = 0; i < world.flowers.length; i++) {
      const f = world.flowers[i];
      const screenX = f.x + camera.x;
      if (screenX < -40 || screenX > w + 40) continue;
      if (world.groundY + camera.y - f.h > h + 20) continue;
      if (Math.abs(screenX - screenPocketX) < 165) continue;
      const sway = prefersReducedMotion ? 0 : Math.sin(windBase * 0.85 + f.phase) * (f.h * 0.08);
      const tipX = f.x + f.lean + sway;
      const tipY = world.groundY - f.h;

      artCtx.globalAlpha = 0.9;
      artCtx.lineWidth = 1.05;
      artCtx.beginPath();
      artCtx.moveTo(f.x, world.groundY + 3);
      artCtx.quadraticCurveTo(f.x + f.lean * 0.4 + sway * 0.45, world.groundY - f.h * 0.55, tipX, tipY);
      artCtx.stroke();

      artCtx.beginPath();
      artCtx.moveTo(f.x + f.lean * 0.42, world.groundY - f.h * 0.45);
      artCtx.lineTo(f.x + f.lean * 0.42 + (f.lean >= 0 ? 5 : -5), world.groundY - f.h * 0.54);
      artCtx.stroke();

      if (f.kind === 'umbel') {
        for (let p = 0; p < 5; p++) {
          const ang = -Math.PI * 0.9 + (p / 4) * Math.PI * 0.8;
          const bx = tipX + Math.cos(ang) * f.size * 1.15;
          const by = tipY + Math.sin(ang) * f.size * 0.95;
          artCtx.beginPath();
          artCtx.moveTo(tipX, tipY);
          artCtx.lineTo(bx, by);
          artCtx.stroke();
          artCtx.beginPath();
          artCtx.arc(bx, by, 1.35, 0, Math.PI * 2);
          artCtx.fill();
        }
      } else if (f.kind === 'bell') {
        artCtx.beginPath();
        artCtx.ellipse(tipX, tipY, f.size * 0.68, f.size * 0.5, f.lean * 0.02, 0, Math.PI * 2);
        artCtx.fill();
      } else {
        for (let p = 0; p < 7; p++) {
          const ang = (p / 7) * Math.PI * 2;
          artCtx.beginPath();
          artCtx.arc(tipX + Math.cos(ang) * f.size * 0.55, tipY + Math.sin(ang) * f.size * 0.55, 1.05, 0, Math.PI * 2);
          artCtx.fill();
        }
      }
    }

    artCtx.restore();
    artCtx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------------------
  // 4. WebGL Printmaking Shader (paper grain + stippled ink + mottle) + 2D Fallback
  // ---------------------------------------------------------------------------
  let gl = null;
  let glProgram = null;
  let glTex = null;
  let glUniforms = {};
  let fallbackCtx = null;

  function initRenderer() {
    try {
      gl = canvas.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: true });
    } catch (_) {
      gl = null;
    }

    if (!gl) {
      fallbackCtx = canvas.getContext('2d');
      return;
    }

    const vsSrc = `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() {
        vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;

    const fsSrc = `
      precision mediump float;
      varying vec2 vUv;
      uniform sampler2D uArt;
      uniform vec2 uRes;

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      float valueNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash12(i + vec2(0.0, 0.0)), hash12(i + vec2(1.0, 0.0)), u.x),
          mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        vec2 px = vUv * uRes;
        vec2 texel = 1.0 / uRes;

        float edgeN = valueNoise(px * 0.24) - 0.5;
        vec2 jitterUv = vUv + vec2(edgeN, valueNoise(px * 0.24 + 17.3) - 0.5) * texel * 1.15;

        float c0 = texture2D(uArt, jitterUv).a;
        float bleed = (
          texture2D(uArt, vUv + vec2(texel.x, 0.0)).a +
          texture2D(uArt, vUv - vec2(texel.x, 0.0)).a +
          texture2D(uArt, vUv + vec2(0.0, texel.y)).a +
          texture2D(uArt, vUv - vec2(0.0, texel.y)).a
        ) * 0.25;

        float fineGrain = hash12(floor(px));
        float fiber = valueNoise(px * vec2(0.04, 0.18));
        float mottle = valueNoise(px * 0.008);

        float inkGrain = 0.84 + 0.28 * hash12(floor(px * 0.85) + 5.7) - 0.08 * fiber;
        float inkMask = clamp(mix(c0, bleed, 0.22) * inkGrain, 0.0, 1.0);

        vec3 paper = vec3(0.162, 0.155, 0.172)
          + (fineGrain - 0.5) * 0.022
          + (mottle - 0.5) * 0.018
          + (fiber - 0.5) * 0.010;

        vec3 ink = vec3(0.735, 0.745, 0.778)
          + (fineGrain - 0.5) * 0.055
          + (mottle - 0.5) * 0.025;

        vec3 col = mix(paper, ink, inkMask);

        vec2 d = abs(vUv - 0.5) * 2.0;
        float edge = smoothstep(0.72, 1.05, max(d.x, d.y));
        col *= 1.0 - edge * 0.22;

        gl_FragColor = vec4(col, 1.0);
      }
    `;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) {
      gl = null;
      fallbackCtx = canvas.getContext('2d');
      return;
    }

    glProgram = gl.createProgram();
    gl.attachShader(glProgram, vs);
    gl.attachShader(glProgram, fs);
    gl.linkProgram(glProgram);
    if (!gl.getProgramParameter(glProgram, gl.LINK_STATUS)) {
      gl = null;
      fallbackCtx = canvas.getContext('2d');
      return;
    }

    gl.useProgram(glProgram);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const loc = gl.getAttribLocation(glProgram, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    glTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, glTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    glUniforms = {
      uArt: gl.getUniformLocation(glProgram, 'uArt'),
      uRes: gl.getUniformLocation(glProgram, 'uRes'),
    };
    gl.uniform1i(glUniforms.uArt, 0);
  }

  function resizeCanvases() {
    generateWorldGeometry();
    const pw = Math.ceil(viewW * dpr);
    const ph = Math.ceil(viewH * dpr);
    canvas.width = pw;
    canvas.height = ph;
    artCanvas.width = pw;
    artCanvas.height = ph;
    if (gl) {
      gl.viewport(0, 0, pw, ph);
    }
  }

  function presentFrame() {
    if (gl && glProgram) {
      gl.useProgram(glProgram);
      gl.uniform2f(glUniforms.uRes, canvas.width, canvas.height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, glTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, artCanvas);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else if (fallbackCtx) {
      fallbackCtx.setTransform(1, 0, 0, 1, 0, 0);
      fallbackCtx.fillStyle = '#28262a';
      fallbackCtx.fillRect(0, 0, canvas.width, canvas.height);
      fallbackCtx.globalAlpha = 0.78;
      fallbackCtx.drawImage(artCanvas, 0, 0);
      fallbackCtx.globalAlpha = 1;
    }
  }

  let startTime = performance.now();
  let lastFrameTime = startTime;

  function animate(now) {
    const dt = Math.min(0.05, (now - lastFrameTime) * 0.001);
    lastFrameTime = now;
    const timeSec = (now - startTime) * 0.001;

    // Frame-rate independent smooth camera glide
    const camAlpha = prefersReducedMotion ? 1 : 1 - Math.exp(-7.5 * dt);
    camera.x += (camera.targetX - camera.x) * camAlpha;
    camera.y += (camera.targetY - camera.y) * camAlpha;
    if (Math.abs(camera.targetX - camera.x) < 0.08) camera.x = camera.targetX;
    if (Math.abs(camera.targetY - camera.y) < 0.08) camera.y = camera.targetY;

    // Steady organic bough growth (runs to 1.24 so final tuft & typewriter finish 100%!)
    branchDefs.forEach((b) => {
      if (b.mode !== 'bough') return;
      const target = activeBranchId === b.id ? 1.24 : 0;
      if (prefersReducedMotion) {
        b.growProgress = target;
      } else if (target > b.growProgress) {
        b.growProgress = Math.min(target, b.growProgress + dt * 1.28);
      } else if (target < b.growProgress) {
        b.growProgress = Math.max(0, b.growProgress - dt * 2.5);
      }
    });

    positionDOMOverlays();
    renderInkScene(timeSec);
    presentFrame();

    requestAnimationFrame(animate);
  }

  initRenderer();
  resizeCanvases();

  // Deep-linking via URL hash (e.g. /#travel, /#study)
  const initialHash = window.location.hash.replace(/^#/, '');
  if (branchById[initialHash]) {
    setBranch(initialHash, false);
  }

  window.addEventListener('resize', resizeCanvases);
  requestAnimationFrame(animate);

  // ---------------------------------------------------------------------------
  // 5. Floating Ambient Music Pill (Web Audio generative synth + optional MP3s)
  // ---------------------------------------------------------------------------
  const tracks = [
    {
      title: 'firefly meadow · ambient',
      notes: [293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.25],
      pad: [146.83, 220.0, 293.66],
      tempoMs: 1650,
    },
    {
      title: 'midnight study · warm keys',
      notes: [261.63, 293.66, 329.63, 349.23, 440.0, 523.25, 659.25],
      pad: [174.61, 220.0, 261.63],
      tempoMs: 1950,
    },
    {
      title: 'rainy station · distant bells',
      notes: [220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25],
      pad: [110.0, 164.81, 220.0],
      tempoMs: 1800,
    },
  ];

  let trackIdx = 0;
  let isPlaying = false;
  let audioCtx = null;
  let masterGain = null;
  let padNodes = [];
  let noteTimer = null;
  let htmlAudio = null;

  const btnToggle = document.getElementById('music-toggle');
  const btnNext = document.getElementById('music-next');
  const trackLabel = document.getElementById('music-track');
  const iconPlay = btnToggle ? btnToggle.querySelector('.icon-play') : null;
  const iconPause = btnToggle ? btnToggle.querySelector('.icon-pause') : null;

  function updateMusicUI() {
    if (trackLabel) trackLabel.textContent = tracks[trackIdx].title;
    if (btnToggle) {
      btnToggle.setAttribute('aria-pressed', String(isPlaying));
      btnToggle.setAttribute('aria-label', isPlaying ? 'Pause ambient audio' : 'Play ambient audio');
    }
    if (iconPlay) iconPlay.toggleAttribute('hidden', isPlaying);
    if (iconPause) iconPause.toggleAttribute('hidden', !isPlaying);
    document.body.classList.toggle('is-playing', isPlaying);
  }

  function stopAudio() {
    if (noteTimer) {
      clearInterval(noteTimer);
      noteTimer = null;
    }
    padNodes.forEach((n) => {
      try { n.stop(); } catch (_) {}
    });
    padNodes = [];
    if (htmlAudio) {
      htmlAudio.pause();
      htmlAudio = null;
    }
    if (masterGain && audioCtx) {
      masterGain.gain.setTargetAtTime(0.0001, audioCtx.currentTime, 0.15);
    }
  }

  function startAudio() {
    stopAudio();
    const track = tracks[trackIdx];

    if (track.src) {
      htmlAudio = new Audio(track.src);
      htmlAudio.loop = true;
      htmlAudio.volume = 0.55;
      htmlAudio.play().catch(() => {});
      return;
    }

    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) return;
    if (!audioCtx) {
      audioCtx = new AudioContextCtor();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.0001;
      masterGain.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }

    const now = audioCtx.currentTime;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setTargetAtTime(0.18, now, 0.6);

    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 460;
    filter.connect(masterGain);

    track.pad.forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      osc.detune.value = (i - 1) * 4;
      gain.gain.value = 0.14;
      osc.connect(gain);
      gain.connect(filter);
      osc.start();
      padNodes.push(osc);
    });

    const playBell = () => {
      if (!isPlaying || !audioCtx) return;
      const t = audioCtx.currentTime;
      const freq = track.notes[Math.floor(Math.random() * track.notes.length)];
      const osc = audioCtx.createOscillator();
      const env = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);

      const lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1100, t);

      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(0.24, t + 0.08);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 2.9);

      osc.connect(lp);
      lp.connect(env);
      env.connect(masterGain);
      osc.start(t);
      osc.stop(t + 3.0);
    };

    playBell();
    noteTimer = setInterval(playBell, track.tempoMs);
  }

  if (btnToggle) {
    btnToggle.addEventListener('click', () => {
      isPlaying = !isPlaying;
      if (isPlaying) startAudio();
      else stopAudio();
      updateMusicUI();
    });
  }

  if (btnNext) {
    btnNext.addEventListener('click', () => {
      trackIdx = (trackIdx + 1) % tracks.length;
      if (isPlaying) startAudio();
      updateMusicUI();
    });
  }

  updateMusicUI();
})();
