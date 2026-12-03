(() => {
  const STORAGE_POS_KEY = 'agy-max:memory-orb-pos-v1';
  const POLL_DETAILS_MS = 15_000;
  const POLL_INDICATOR_MS = 60_000;
  const DEFAULT_HEALTHY_CAP_MB = 5500;

  function toneInfo(snapshot, uiText) {
    const totalMb = Number(snapshot?.totalMb) || 0;
    const orphanCount = Array.isArray(snapshot?.orphans) ? snapshot.orphans.length : 0;
    const tone = snapshot?.tone || (totalMb >= 4000 || orphanCount >= 2 ? 'bloated' : (totalMb >= 2200 || orphanCount > 0 ? 'warm' : 'healthy'));
    if (tone === 'bloated') {
      return {
        tone: 'bloated',
        color: '#ef4444',
        back: '#f87171',
        bg: 'rgba(239, 68, 68, 0.15)',
        label: uiText('拥挤', 'High')
      };
    }
    if (tone === 'warm') {
      return {
        tone: 'warm',
        color: '#f59e0b',
        back: '#fbbf24',
        bg: 'rgba(245, 158, 11, 0.16)',
        label: uiText('偏高', 'Warm')
      };
    }
    return {
      tone: 'healthy',
      color: '#10b981',
      back: '#34d399',
      bg: 'rgba(16, 185, 129, 0.15)',
      label: uiText('健康', 'Healthy')
    };
  }

  function formatMemShort(mb, unit = 'gb') {
    const val = Math.max(0, Number(mb) || 0);
    if (unit === 'pct') {
      const pct = Math.min(99, Math.max(5, Math.round((val / DEFAULT_HEALTHY_CAP_MB) * 100)));
      return `${pct}%`;
    }
    if (val >= 1000) return `${(val / 1024).toFixed(1)}G`;
    return `${Math.round(val)}M`;
  }

  function formatMemDetail(mb) {
    const val = Math.max(0, Number(mb) || 0);
    if (val >= 1024) return `${(val / 1024).toFixed(2)} GB`;
    return `${Math.round(val)} MB`;
  }

  function buildSvgWavePath(size, level, phase, amp) {
    const clamped = Math.max(0.12, Math.min(0.92, Number(level) || 0.25));
    const yBase = size - Math.max(size * 0.12, Math.min(size * 0.9, clamped * size * 0.92));
    const step = Math.max(2, Math.round(size / 16));
    let d = `M 0 ${size} L 0 ${yBase.toFixed(2)}`;
    for (let x = 0; x <= size; x += step) {
      const y = yBase + Math.sin((x / size) * Math.PI * 2 + phase) * amp;
      d += ` L ${x} ${y.toFixed(2)}`;
    }
    if (size % step !== 0) {
      const yEnd = yBase + Math.sin(Math.PI * 2 + phase) * amp;
      d += ` L ${size} ${yEnd.toFixed(2)}`;
    }
    d += ` L ${size} ${size} Z`;
    return d;
  }

  globalThis.__agyCreateMemoryGuard = function createMemoryGuard(env) {
    const doc = env.document || (typeof document !== 'undefined' ? document : null);
    const win = env.window || (typeof window !== 'undefined' ? window : globalThis);
    const uiText = (zh, en) => (typeof env.uiText === 'function' ? env.uiText(zh, en) : zh);

    let disposed = false;
    let snapshot = null;
    let loadingPromise = null;
    let boosting = false;
    let restartingLs = false;
    let lastBoostResult = null;
    let lastError = '';
    let popoverOpen = false;
    let pollTimer = null;
    let pollInterval = 0;
    let visiblePanels = 0;
    let toastTimer = null;
    let reconnectTimer = null;

    // Orb position & wave physics state (0% CPU when settled)
    let pos = { x: -1, y: 108, dock: 'right' };
    try {
      const raw = win?.localStorage?.getItem?.(STORAGE_POS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Number.isFinite(parsed?.y)) {
          pos = {
            x: Number.isFinite(parsed.x) ? parsed.x : -1,
            y: parsed.y,
            dock: ['left', 'right', 'none'].includes(parsed.dock) ? parsed.dock : 'right'
          };
        }
      }
    } catch {}

    let wavePhase = 0;
    let waveAmp = 2.0;
    let targetLevel = 0.32;
    let displayLevel = 0.32;
    let rafId = 0;
    let lastWaveKey = '';
    let lastPopoverKey = '';
    let lastOrbAccent = '';
    let lastDockAccent = '';

    const setText = (el, val) => { if (el && el.textContent !== val) el.textContent = val; };
    const setAttr = (el, k, val) => { if (el && el.getAttribute?.(k) !== val) el.setAttribute?.(k, val); };
    const setDisplay = (el, val) => { if (el?.style && el.style.display !== val) el.style.display = val; };

    let styleEl = null;
    let orbRoot = null;
    let orbShell = null;
    let orbBadge = null;
    let orbMainVal = null;
    let orbSubVal = null;
    let orbDetailBtn = null;
    let waveBackEl = null;
    let waveFrontEl = null;
    let toastEl = null;
    let toastDotEl = null;
    let toastTextEl = null;
    let popoverEl = null;
    let dockPillBtn = null;
    let dockDotEl = null;
    let dockLabelEl = null;
    let dockBadgeEl = null;
    const cleanups = [];
    doc?.addEventListener?.('visibilitychange', ensurePolling);
    cleanups.push(() => doc?.removeEventListener?.('visibilitychange', ensurePolling));

    function isActive() {
      const opts = env.options?.() || {};
      return !disposed && opts.enabled !== false && (typeof env.hasModule === 'function' ? env.hasModule('memory-guard') : true);
    }

    function notifyChange() {
      syncDom();
      try { env.emit?.(); } catch {}
    }

    function ensureStyle() {
      if (styleEl || !doc?.head?.appendChild || typeof doc.createElement !== 'function') return;
      styleEl = doc.createElement('style');
      styleEl.dataset.agyMemoryGuardStyle = '';
      styleEl.textContent = `
        html[data-agy-memory-eco] [data-testid="conversation-view"] .animate-shimmer-text{color:var(--muted-foreground)}
        html[data-agy-memory-eco] [data-testid="conversation-view"] .animate-shimmer-text :is(.shimmer-text-mask,.shimmer-text-content){
          display:contents;
          animation:none!important;
          -webkit-mask-image:none!important;
          mask-image:none!important;
          will-change:auto;
        }
        @keyframes agy-mem-spin{to{transform:rotate(360deg)}}
        .agy-mem-orb-anchor{
          position:fixed;z-index:2147483000;width:46px;height:46px;touch-action:none;user-select:none;
          transition:left 200ms cubic-bezier(.22,1,.36,1),top 200ms cubic-bezier(.22,1,.36,1),transform 200ms cubic-bezier(.22,1,.36,1),opacity 180ms ease;
        }
        .agy-mem-orb-anchor[data-dragging="true"]{transition:none!important}
        .agy-mem-orb-anchor[data-dock="right"]:not(:hover):not([data-open="true"]):not([data-boosting="true"]){transform:translateX(22px);opacity:.84}
        .agy-mem-orb-anchor[data-dock="left"]:not(:hover):not([data-open="true"]):not([data-boosting="true"]){transform:translateX(-22px);opacity:.84}
        .agy-mem-orb-shell{
          position:relative;width:46px;height:46px;border-radius:9999px;cursor:grab;overflow:hidden;
          background:color-mix(in srgb,var(--card,#18181b) 84%,transparent);
          backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
          border:1.5px solid color-mix(in srgb,var(--agy-orb-accent,#10b981) 54%,var(--border,#3f3f46));
          box-shadow:0 6px 18px rgba(0,0,0,.2),inset 0 2px 4px rgba(255,255,255,.34),inset 0 -3px 6px rgba(0,0,0,.18);
          transition:transform 150ms cubic-bezier(.22,1,.36,1),border-color 240ms ease,box-shadow 240ms ease;
        }
        .agy-mem-orb-shell:hover{
          transform:scale(1.06);
          box-shadow:0 8px 22px rgba(0,0,0,.26),0 0 0 3px color-mix(in srgb,var(--agy-orb-accent,#10b981) 20%,transparent),inset 0 2px 5px rgba(255,255,255,.42);
        }
        .agy-mem-orb-shell:active{cursor:grabbing;transform:scale(.95)}
        .agy-mem-orb-gloss{
          position:absolute;top:3px;left:8px;width:21px;height:9px;border-radius:9999px;
          background:linear-gradient(180deg,rgba(255,255,255,.52),rgba(255,255,255,0));pointer-events:none;z-index:4;
        }
        .agy-mem-orb-ring{
          position:absolute;inset:2px;border-radius:9999px;border:2px dashed rgba(255,255,255,.88);z-index:6;pointer-events:none;opacity:0;
        }
        .agy-mem-orb-anchor[data-boosting="true"] .agy-mem-orb-ring{opacity:1;animation:agy-mem-spin .65s linear infinite}
        .agy-mem-orb-readout{
          position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;align-items:center;justify-content:center;
          pointer-events:none;font-variant-numeric:tabular-nums;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.48);
        }
        .agy-mem-orb-val{font-size:11.5px;font-weight:700;line-height:1}
        .agy-mem-orb-sub{font-size:9.5px;line-height:1.15;opacity:.92;margin-top:1px}
        .agy-mem-orb-badge{
          position:absolute;top:-2px;right:-2px;z-index:8;min-width:16px;height:16px;padding:0 4px;border-radius:9999px;
          background:#ef4444;color:#fff;font-size:10px;font-weight:700;line-height:16px;text-align:center;
          box-shadow:0 0 0 2px var(--background,#09090b);
        }
        .agy-mem-orb-chev{
          position:absolute;bottom:-5px;left:50%;transform:translateX(-50%);z-index:9;width:18px;height:14px;padding:0;
          border-radius:9999px;border:1px solid var(--border,#3f3f46);background:var(--card,#18181b);color:var(--muted-foreground,#a1a1aa);
          display:inline-flex;align-items:center;justify-content:center;cursor:pointer;opacity:0;transition:opacity 140ms ease,color 120ms ease;
        }
        .agy-mem-orb-anchor:hover .agy-mem-orb-chev,.agy-mem-orb-anchor[data-open="true"] .agy-mem-orb-chev{opacity:1}
        .agy-mem-orb-chev:hover{color:var(--foreground,#fafafa)}
        .agy-mem-toast{
          position:fixed;z-index:2147483002;white-space:nowrap;padding:6px 11px;border-radius:9999px;
          background:var(--card,#18181b);border:1px solid var(--border,#3f3f46);color:var(--foreground,#fafafa);
          font-size:12px;font-weight:500;box-shadow:0 8px 24px rgba(0,0,0,.22);display:inline-flex;align-items:center;gap:6px;
          opacity:0;pointer-events:none;transform:translateY(4px);transition:opacity 180ms ease,transform 180ms cubic-bezier(.22,1,.36,1);
        }
        .agy-mem-toast[data-show="true"]{opacity:1;transform:translateY(0)}
        .agy-mem-popover{
          position:fixed;z-index:2147483005;width:272px;padding:12px;border-radius:12px;
          background:var(--card,#18181b);border:1px solid var(--border,#3f3f46);color:var(--foreground,#fafafa);
          box-shadow:0 12px 32px rgba(0,0,0,.26);display:flex;flex-direction:column;gap:10px;font-size:12px;
        }
        .agy-mem-dock-pill{
          display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 7px;border-radius:6px;
          border:1px solid color-mix(in srgb,var(--agy-orb-accent,#10b981) 42%,var(--border,#3f3f46));
          background:color-mix(in srgb,var(--agy-orb-accent,#10b981) 12%,transparent);
          color:var(--foreground);font:inherit;font-size:12px;font-variant-numeric:tabular-nums;cursor:pointer;
          transition:background-color 140ms ease,transform 120ms ease;
        }
        .agy-mem-dock-pill:hover{background:color-mix(in srgb,var(--agy-orb-accent,#10b981) 20%,transparent)}
        .agy-mem-dock-pill:active{transform:scale(.96)}
        @media(prefers-reduced-motion:reduce){
          .agy-mem-orb-anchor,.agy-mem-orb-shell,.agy-mem-toast{transition:none!important}
          .agy-mem-orb-anchor[data-boosting="true"] .agy-mem-orb-ring{animation:none!important}
        }
      `;
      doc.head.appendChild(styleEl);
    }

    function saveOrbPos() {
      try {
        win?.localStorage?.setItem?.(STORAGE_POS_KEY, JSON.stringify(pos));
      } catch {}
    }

    function viewportSize() {
      return {
        w: Number(win?.innerWidth) || 1280,
        h: Number(win?.innerHeight) || 800
      };
    }

    function clampOrbPos(snapEdge = false) {
      const { w, h } = viewportSize();
      if (pos.x < 0) pos.x = w - 52;
      if (pos.dock === 'right' && !snapEdge) pos.x = w - 52;
      else if (pos.dock === 'left' && !snapEdge) pos.x = 6;
      pos.x = Math.min(Math.max(6, pos.x), Math.max(6, w - 52));
      pos.y = Math.min(Math.max(44, pos.y), Math.max(44, h - 64));

      if (snapEdge) {
        if (pos.x <= 42) {
          pos.x = 6;
          pos.dock = 'left';
        } else if (pos.x >= w - 88) {
          pos.x = w - 52;
          pos.dock = 'right';
        } else {
          pos.dock = 'none';
        }
        saveOrbPos();
      }
      if (orbRoot) {
        orbRoot.style.left = `${Math.round(pos.x)}px`;
        orbRoot.style.top = `${Math.round(pos.y)}px`;
        orbRoot.setAttribute('data-dock', pos.dock);
      }
      positionFloatingOverlays();
    }

    function positionFloatingOverlays() {
      if (!toastEl && !popoverEl) return;
      const { w, h } = viewportSize();
      const opts = env.options?.() || {};
      let refX = pos.x < 0 ? w - 52 : pos.x;
      let refY = pos.y;
      if (opts.memoryOrbMode === 'dock' && dockPillBtn?.getBoundingClientRect) {
        const r = dockPillBtn.getBoundingClientRect();
        if (r.width > 0) {
          refX = r.left;
          refY = r.top;
        }
      }
      const onRight = refX > w * 0.5;
      if (toastEl) {
        const tx = onRight ? Math.max(12, refX - (toastEl.offsetWidth || 210) - 10) : Math.min(w - 220, refX + 56);
        const ty = opts.memoryOrbMode === 'dock' ? Math.max(12, refY - 38) : Math.min(h - 44, Math.max(16, refY + 8));
        toastEl.style.left = `${Math.round(tx)}px`;
        toastEl.style.top = `${Math.round(ty)}px`;
      }
      if (popoverEl && popoverOpen) {
        const pw = 272;
        const ph = popoverEl.offsetHeight || 270;
        const px = opts.memoryOrbMode === 'dock'
          ? Math.min(Math.max(12, refX - pw + 60), Math.max(12, w - pw - 12))
          : (onRight ? Math.max(12, refX - pw - 10) : Math.min(w - pw - 12, refX + 56));
        const py = opts.memoryOrbMode === 'dock'
          ? Math.max(12, refY - ph - 10)
          : Math.min(Math.max(16, refY - 36), Math.max(16, h - ph - 16));
        popoverEl.style.left = `${Math.round(px)}px`;
        popoverEl.style.top = `${Math.round(py)}px`;
      }
    }

    function wakeWave(boostAmp = 2.6) {
      if (orbRoot?.style.display !== 'block' || doc?.visibilityState === 'hidden' || !waveFrontEl || !waveBackEl) return;
      if (typeof win?.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        displayLevel = targetLevel;
        const tone = toneInfo(snapshot, uiText);
        waveBackEl.setAttribute('fill', tone.back);
        waveFrontEl.setAttribute('fill', tone.color);
        waveBackEl.setAttribute('d', buildSvgWavePath(46, displayLevel, 0.8, 1.0));
        waveFrontEl.setAttribute('d', buildSvgWavePath(46, displayLevel, 0, 1.0));
        return;
      }
      waveAmp = Math.max(waveAmp, boostAmp);
      if (!rafId && typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(stepWave);
      }
    }

    function stepWave() {
      rafId = 0;
      if (disposed || orbRoot?.style.display !== 'block' || doc?.visibilityState === 'hidden' || !waveFrontEl || !waveBackEl) return;
      const speed = boosting ? 0.34 : 0.085;
      wavePhase += speed;
      displayLevel += (targetLevel - displayLevel) * (boosting ? 0.14 : 0.1);
      waveAmp = boosting ? 4.0 : waveAmp * 0.962;

      const tone = toneInfo(snapshot, uiText);
      waveBackEl.setAttribute('fill', tone.back);
      waveFrontEl.setAttribute('fill', tone.color);
      waveBackEl.setAttribute('d', buildSvgWavePath(46, displayLevel, -wavePhase * 0.8 + 1.3, Math.max(0.9, waveAmp * 0.85)));
      waveFrontEl.setAttribute('d', buildSvgWavePath(46, displayLevel, wavePhase, Math.max(1.0, waveAmp)));

      if (boosting || Math.abs(targetLevel - displayLevel) > 0.004 || waveAmp > 1.12) {
        if (typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(stepWave);
        }
      }
    }

    function showToast(message, color = '#10b981') {
      if (!toastEl || !toastDotEl || !toastTextEl) return;
      clearTimeout(toastTimer);
      toastDotEl.style.background = color;
      toastTextEl.textContent = message;
      toastEl.setAttribute('data-show', 'true');
      positionFloatingOverlays();
      toastTimer = setTimeout(() => {
        toastEl?.setAttribute('data-show', 'false');
      }, 3000);
    }

    function ensureOrbDom() {
      if (orbRoot || !doc?.body?.appendChild || typeof doc.createElement !== 'function') return;
      ensureStyle();

      orbRoot = doc.createElement('div');
      orbRoot.className = 'agy-mem-orb-anchor';
      orbRoot.dataset.testid = 'agy-memory-orb';
      orbRoot.setAttribute('data-agy-powertools-root', 'memory-guard');
      orbRoot.setAttribute('data-dock', pos.dock);
      orbRoot.setAttribute('data-open', 'false');
      orbRoot.setAttribute('data-boosting', 'false');

      orbBadge = doc.createElement('div');
      orbBadge.className = 'agy-mem-orb-badge';
      orbBadge.dataset.testid = 'agy-memory-orb-badge';
      orbBadge.style.display = 'none';

      orbShell = doc.createElement('div');
      orbShell.className = 'agy-mem-orb-shell';
      orbShell.dataset.testid = 'agy-memory-orb-trigger';

      const gloss = doc.createElement('div');
      gloss.className = 'agy-mem-orb-gloss';
      const ring = doc.createElement('div');
      ring.className = 'agy-mem-orb-ring';

      const svgNs = 'http://www.w3.org/2000/svg';
      const svg = doc.createElementNS ? doc.createElementNS(svgNs, 'svg') : doc.createElement('svg');
      svg.setAttribute('viewBox', '0 0 46 46');
      svg.setAttribute('style', 'width:100%;height:100%;display:block');
      const defs = doc.createElementNS ? doc.createElementNS(svgNs, 'defs') : doc.createElement('defs');
      const clip = doc.createElementNS ? doc.createElementNS(svgNs, 'clipPath') : doc.createElement('clipPath');
      clip.setAttribute('id', 'agyMemOrbClip');
      const circle = doc.createElementNS ? doc.createElementNS(svgNs, 'circle') : doc.createElement('circle');
      circle.setAttribute('cx', '23');
      circle.setAttribute('cy', '23');
      circle.setAttribute('r', '21.5');
      clip.appendChild(circle);
      defs.appendChild(clip);
      const g = doc.createElementNS ? doc.createElementNS(svgNs, 'g') : doc.createElement('g');
      g.setAttribute('clip-path', 'url(#agyMemOrbClip)');
      waveBackEl = doc.createElementNS ? doc.createElementNS(svgNs, 'path') : doc.createElement('path');
      waveBackEl.setAttribute('fill-opacity', '0.45');
      waveFrontEl = doc.createElementNS ? doc.createElementNS(svgNs, 'path') : doc.createElement('path');
      waveFrontEl.setAttribute('fill-opacity', '0.88');
      g.appendChild(waveBackEl);
      g.appendChild(waveFrontEl);
      svg.appendChild(defs);
      svg.appendChild(g);

      const readout = doc.createElement('div');
      readout.className = 'agy-mem-orb-readout';
      orbMainVal = doc.createElement('span');
      orbMainVal.className = 'agy-mem-orb-val';
      orbMainVal.textContent = '--';
      orbSubVal = doc.createElement('span');
      orbSubVal.className = 'agy-mem-orb-sub';
      orbSubVal.textContent = uiText('加速', 'Boost');
      readout.appendChild(orbMainVal);
      readout.appendChild(orbSubVal);

      orbShell.appendChild(gloss);
      orbShell.appendChild(ring);
      orbShell.appendChild(svg);
      orbShell.appendChild(readout);

      orbDetailBtn = doc.createElement('button');
      orbDetailBtn.type = 'button';
      orbDetailBtn.className = 'agy-mem-orb-chev';
      orbDetailBtn.dataset.testid = 'agy-memory-orb-detail-btn';
      orbDetailBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 4.5L6 7.5L9 4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

      orbRoot.appendChild(orbBadge);
      orbRoot.appendChild(orbShell);
      orbRoot.appendChild(orbDetailBtn);
      doc.body.appendChild(orbRoot);

      toastEl = doc.createElement('div');
      toastEl.className = 'agy-mem-toast';
      toastEl.dataset.testid = 'agy-memory-toast';
      toastEl.setAttribute('data-agy-powertools-root', 'memory-guard');
      toastDotEl = doc.createElement('span');
      toastDotEl.style.cssText = 'width:8px;height:8px;border-radius:9999px;flex:none;background:#10b981';
      toastTextEl = doc.createElement('span');
      toastEl.appendChild(toastDotEl);
      toastEl.appendChild(toastTextEl);
      doc.body.appendChild(toastEl);

      popoverEl = doc.createElement('div');
      popoverEl.className = 'agy-mem-popover';
      popoverEl.dataset.testid = 'agy-memory-popover';
      popoverEl.setAttribute('data-agy-powertools-root', 'memory-guard');
      popoverEl.style.display = 'none';
      doc.body.appendChild(popoverEl);

      // Drag + Click interaction
      let drag = null;
      const onDown = e => {
        if (e.button !== 0) return;
        drag = {
          id: e.pointerId,
          sx: e.clientX,
          sy: e.clientY,
          ox: pos.x < 0 ? viewportSize().w - 52 : pos.x,
          oy: pos.y,
          moved: false
        };
        try { orbShell.setPointerCapture?.(e.pointerId); } catch {}
      };
      const onMove = e => {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.sx;
        const dy = e.clientY - drag.sy;
        if (Math.hypot(dx, dy) > 4) {
          drag.moved = true;
          pos.dock = 'none';
          orbRoot.setAttribute('data-dragging', 'true');
          orbRoot.setAttribute('data-dock', 'none');
        }
        if (drag.moved) {
          const { w, h } = viewportSize();
          pos.x = Math.min(Math.max(6, drag.ox + dx), Math.max(6, w - 52));
          pos.y = Math.min(Math.max(44, drag.oy + dy), Math.max(44, h - 64));
          orbRoot.style.left = `${Math.round(pos.x)}px`;
          orbRoot.style.top = `${Math.round(pos.y)}px`;
          positionFloatingOverlays();
          wakeWave(2.8);
        }
      };
      const onUp = e => {
        if (!drag || e.pointerId !== drag.id) return;
        const moved = drag.moved;
        drag = null;
        orbRoot.removeAttribute('data-dragging');
        if (moved) clampOrbPos(true);
        else void triggerBoost();
      };
      const onContext = e => {
        e.preventDefault();
        popoverOpen = !popoverOpen;
        sync();
      };
      const onDetailClick = e => {
        e.stopPropagation();
        popoverOpen = !popoverOpen;
        sync();
      };
      const onDocDown = e => {
        if (!popoverOpen) return;
        const t = e.target;
        if (popoverEl?.contains?.(t) || orbRoot?.contains?.(t) || dockPillBtn?.contains?.(t)) return;
        popoverOpen = false;
        sync();
      };
      const onResize = () => clampOrbPos(false);

      orbShell.addEventListener?.('pointerdown', onDown);
      orbShell.addEventListener?.('pointermove', onMove);
      orbShell.addEventListener?.('pointerup', onUp);
      orbShell.addEventListener?.('pointercancel', onUp);
      orbShell.addEventListener?.('contextmenu', onContext);
      orbDetailBtn.addEventListener?.('click', onDetailClick);
      doc.addEventListener?.('pointerdown', onDocDown, true);
      win?.addEventListener?.('resize', onResize);

      cleanups.push(() => {
        doc.removeEventListener?.('pointerdown', onDocDown, true);
        win?.removeEventListener?.('resize', onResize);
      });

      clampOrbPos(false);
    }

    function ensureDockPillMounted(show) {
      if (!doc?.querySelector) return;
      const stripRight = doc.querySelector('.agy-composer-under-right');
      if (!show || !stripRight) {
        if (dockPillBtn) setDisplay(dockPillBtn, 'none');
        return;
      }
      ensureOrbDom();
      if (!dockPillBtn) {
        dockPillBtn = doc.createElement('button');
        dockPillBtn.type = 'button';
        dockPillBtn.className = 'agy-mem-dock-pill';
        dockPillBtn.dataset.testid = 'agy-memory-dock-pill';
        dockPillBtn.setAttribute('data-agy-powertools-root', 'memory-guard');
        dockDotEl = doc.createElement('span');
        dockDotEl.style.cssText = 'width:7px;height:7px;border-radius:9999px;flex:none;background:#10b981';
        dockLabelEl = doc.createElement('span');
        dockLabelEl.style.fontWeight = '600';
        dockLabelEl.textContent = '--';
        dockBadgeEl = doc.createElement('span');
        dockBadgeEl.style.cssText = 'padding:0 4px;border-radius:4px;font-size:10px;font-weight:700;background:#ef4444;color:#fff;display:none';
        dockPillBtn.appendChild(dockDotEl);
        dockPillBtn.appendChild(dockLabelEl);
        dockPillBtn.appendChild(dockBadgeEl);
        dockPillBtn.addEventListener?.('click', () => { void triggerBoost(); });
        dockPillBtn.addEventListener?.('contextmenu', e => {
          e.preventDefault();
          popoverOpen = !popoverOpen;
          sync();
        });
      }
      if (dockPillBtn.parentElement !== stripRight) {
        stripRight.insertBefore(dockPillBtn, stripRight.firstChild);
      }
      setDisplay(dockPillBtn, 'inline-flex');
    }

    function renderPopoverDom() {
      if (!popoverEl) return;
      if (!popoverOpen) {
        setDisplay(popoverEl, 'none');
        lastPopoverKey = '';
        return;
      }

      const opts = env.options?.() || {};
      const snap = snapshot;
      const tone = toneInfo(snap, uiText);
      const totalMb = Number(snap?.totalMb) || 0;
      const orphansCount = snap?.orphans?.length || 0;
      const isTurnBusy = env.isLanguageServerBusy?.() !== false;
      const popKey = [
        snap?.updatedAtMs || 0,
        totalMb,
        orphansCount,
        Number(snap?.lsMb) || 0,
        Number(snap?.lsCooldownRemainingMs) || 0,
        snap?.canRestartLs ? 1 : 0,
        boosting ? 1 : 0,
        restartingLs ? 1 : 0,
        isTurnBusy ? 1 : 0,
        opts.memoryEcoCss ? 1 : 0,
        opts.language || '',
        opts.memoryOrbUnit || ''
      ].join('|');
      if (popoverEl.style.display === 'flex' && lastPopoverKey === popKey) return;
      lastPopoverKey = popKey;
      popoverEl.style.display = 'flex';
      popoverEl.textContent = '';

      // Header
      const head = doc.createElement('div');
      head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px';
      const headLeft = doc.createElement('div');
      const titleRow = doc.createElement('div');
      titleRow.style.cssText = 'display:flex;align-items:center;gap:6px;font-weight:600';
      const titleSpan = doc.createElement('span');
      titleSpan.textContent = uiText('Antigravity 内存体检', 'Memory Health');
      const tag = doc.createElement('span');
      tag.style.cssText = `padding:1px 6px;border-radius:4px;font-size:11px;font-weight:600;background:${tone.bg};color:${tone.color}`;
      tag.textContent = tone.label;
      titleRow.appendChild(titleSpan);
      titleRow.appendChild(tag);

      const subRow = doc.createElement('div');
      subRow.style.cssText = 'font-size:11px;color:var(--muted-foreground);margin-top:2px;font-variant-numeric:tabular-nums';
      subRow.textContent = snap
        ? uiText(`总占用 ${formatMemDetail(totalMb)} / ${snap.processCount || 0} 个进程`, `Total ${formatMemDetail(totalMb)} / ${snap.processCount || 0} procs`)
        : uiText('正在采样进程树...', 'Sampling processes...');
      headLeft.appendChild(titleRow);
      headLeft.appendChild(subRow);

      const boostBtn = doc.createElement('button');
      boostBtn.type = 'button';
      boostBtn.dataset.testid = 'agy-memory-pop-boost';
      boostBtn.style.cssText = 'padding:5px 10px;border:0;border-radius:7px;background:var(--primary,#2563eb);color:var(--primary-foreground,#fff);font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap';
      boostBtn.disabled = boosting;
      boostBtn.textContent = boosting ? uiText('清理中...', 'Cleaning...') : uiText('一键加速', 'Boost');
      boostBtn.addEventListener?.('click', () => { void triggerBoost(); });

      head.appendChild(headLeft);
      head.appendChild(boostBtn);
      popoverEl.appendChild(head);

      // 4-part Breakdown
      const listWrap = doc.createElement('div');
      listWrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid var(--border)';
      const b = snap?.buckets || {};
      const rows = [
        { label: uiText('界面与内置网页', 'UI & WebViews'), mb: b.rendererMb || 0, color: '#3b82f6' },
        { label: uiText('后台语言管家', 'Language Server'), mb: b.languageServerMb || 0, color: (b.languageServerMb || 0) > 2000 ? '#f59e0b' : '#10b981' },
        { label: uiText('插件与 MCP 工具', 'Plugins & MCP'), mb: b.pluginsMcpMb || 0, color: '#8b5cf6' },
        {
          label: orphansCount > 0 ? uiText(`残留孤儿进程 (${orphansCount}个)`, `Orphaned (${orphansCount})`) : uiText('残留孤儿进程', 'Orphaned procs'),
          mb: b.orphansMb || 0,
          color: orphansCount > 0 ? '#ef4444' : '#94a3b8'
        }
      ];
      for (const r of rows) {
        const pct = totalMb > 0 ? Math.min(100, Math.round((r.mb / totalMb) * 100)) : 0;
        const item = doc.createElement('div');
        item.style.cssText = 'display:flex;flex-direction:column;gap:3px';
        const top = doc.createElement('div');
        top.style.cssText = 'display:flex;align-items:center;justify-content:space-between;font-size:11.5px';
        const nameEl = doc.createElement('span');
        nameEl.style.color = 'var(--muted-foreground)';
        nameEl.textContent = r.label;
        const valEl = doc.createElement('span');
        valEl.style.cssText = 'font-weight:500;font-variant-numeric:tabular-nums';
        valEl.textContent = formatMemDetail(r.mb);
        top.appendChild(nameEl);
        top.appendChild(valEl);

        const bar = doc.createElement('div');
        bar.style.cssText = 'width:100%;height:5px;border-radius:9999px;background:var(--secondary);overflow:hidden';
        const fill = doc.createElement('div');
        fill.style.cssText = `width:${pct}%;height:100%;border-radius:9999px;background:${r.color}`;
        bar.appendChild(fill);
        item.appendChild(top);
        item.appendChild(bar);
        listWrap.appendChild(item);
      }
      popoverEl.appendChild(listWrap);

      // Controls: Eco toggle + Deep Restart + Open Panel
      const foot = doc.createElement('div');
      foot.style.cssText = 'display:flex;flex-direction:column;gap:7px;padding-top:8px;border-top:1px solid var(--border)';

      const ecoRow = doc.createElement('label');
      ecoRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;cursor:pointer;font-size:11.5px';
      const ecoTxt = doc.createElement('span');
      ecoTxt.style.color = 'var(--muted-foreground)';
      ecoTxt.textContent = uiText('省电样式（停用等待流光）', 'Eco mode (pause waiting shimmer)');
      const ecoChk = doc.createElement('input');
      ecoChk.type = 'checkbox';
      ecoChk.checked = Boolean(opts.memoryEcoCss);
      ecoChk.style.cursor = 'pointer';
      ecoChk.addEventListener?.('change', () => {
        void env.change?.({ memoryEcoCss: ecoChk.checked });
      });
      ecoRow.appendChild(ecoTxt);
      ecoRow.appendChild(ecoChk);
      foot.appendChild(ecoRow);

      const lsMb = Number(snap?.lsMb) || 0;
      const cooldownMs = Number(snap?.lsCooldownRemainingMs) || 0;
      const canRestart = Boolean(!restartingLs && !isTurnBusy && snap?.canRestartLs);
      const lsBtn = doc.createElement('button');
      lsBtn.type = 'button';
      lsBtn.dataset.testid = 'agy-memory-pop-restart-ls';
      lsBtn.disabled = !canRestart;
      lsBtn.style.cssText = `width:100%;padding:6px 9px;border-radius:7px;border:1px solid var(--border);background:var(--secondary);color:var(--foreground);font-size:11.5px;font-weight:500;display:flex;align-items:center;justify-content:space-between;cursor:${canRestart ? 'pointer' : 'not-allowed'};opacity:${canRestart ? '1' : '0.58'}`;
      const lsLeft = doc.createElement('span');
      const lsRight = doc.createElement('span');
      lsRight.style.cssText = 'color:var(--muted-foreground);font-variant-numeric:tabular-nums';
      if (restartingLs) {
        lsLeft.textContent = uiText('正在平滑重连语言管家...', 'Reconnecting LS...');
        lsRight.textContent = uiText('请稍候', 'Wait');
      } else if (isTurnBusy) {
        lsLeft.textContent = uiText('等待所有会话与后台任务空闲', 'Waiting for all sessions and background tasks to be idle');
        lsRight.textContent = uiText('空闲可用', 'Idle only');
      } else if (cooldownMs > 0) {
        lsLeft.textContent = uiText('深度回血冷却保护中', 'Cooldown active');
        lsRight.textContent = `${Math.ceil(cooldownMs / 60000)}m`;
      } else if (!snap?.canRestartLs) {
        lsLeft.textContent = uiText('当前无需或无法重启语言管家', 'Language server restart unavailable');
        lsRight.textContent = formatMemShort(lsMb, 'gb');
      } else {
        lsLeft.textContent = uiText('深度回血：重启语言管家', 'Restart Language Server');
        lsRight.textContent = formatMemShort(lsMb, 'gb');
      }
      lsBtn.appendChild(lsLeft);
      lsBtn.appendChild(lsRight);
      lsBtn.addEventListener?.('click', () => { if (canRestart) void triggerRestartLs(); });
      foot.appendChild(lsBtn);

      const openPanelBtn = doc.createElement('button');
      openPanelBtn.type = 'button';
      openPanelBtn.dataset.testid = 'agy-memory-open-panel';
      openPanelBtn.style.cssText = 'width:100%;padding:5px 8px;border:0;border-radius:6px;background:transparent;color:var(--primary,#3b82f6);font-size:11.5px;font-weight:500;cursor:pointer;text-align:center';
      openPanelBtn.textContent = uiText('打开「内存优化」完整面板', 'Open Memory Optimization Panel');
      openPanelBtn.addEventListener?.('click', () => {
        popoverOpen = false;
        sync();
        env.openManagementTab?.('memory');
      });
      foot.appendChild(openPanelBtn);

      popoverEl.appendChild(foot);
      positionFloatingOverlays();
    }

    function syncDom() {
      if (!doc?.documentElement) return;
      const active = isActive();
      const opts = env.options?.() || {};

      if (active && opts.memoryEcoCss) {
        ensureStyle();
        if (!doc.documentElement.hasAttribute?.('data-agy-memory-eco')) {
          doc.documentElement.setAttribute?.('data-agy-memory-eco', '');
        }
      } else if (doc.documentElement.hasAttribute?.('data-agy-memory-eco') !== false) {
        doc.documentElement.removeAttribute?.('data-agy-memory-eco');
      }

      const inManagementPage = typeof location !== 'undefined' && location.pathname === '/powertools';
      const showOrbFeature = active && opts.memoryOrb !== false;
      const wantFloat = showOrbFeature && opts.memoryOrbMode !== 'dock' && !inManagementPage;
      const wantDock = showOrbFeature && opts.memoryOrbMode === 'dock';

      if (!wantFloat && !wantDock) {
        if (orbRoot) setDisplay(orbRoot, 'none');
        if (dockPillBtn) setDisplay(dockPillBtn, 'none');
        if (popoverEl) setDisplay(popoverEl, 'none');
        popoverOpen = false;
        lastWaveKey = '';
        lastPopoverKey = '';
        return;
      }

      ensureOrbDom();
      const tone = toneInfo(snapshot, uiText);
      const totalMb = Number(snapshot?.totalMb) || 0;
      const orphansCount = snapshot?.orphans?.length || 0;
      const readout = snapshot ? formatMemShort(totalMb, opts.memoryOrbUnit || 'gb') : '--';
      targetLevel = snapshot ? Math.min(0.9, Math.max(0.18, totalMb / DEFAULT_HEALTHY_CAP_MB)) : 0.25;

      if (orbRoot) {
        if (lastOrbAccent !== tone.color) {
          orbRoot.style.setProperty?.('--agy-orb-accent', tone.color);
          lastOrbAccent = tone.color;
        }
        setDisplay(orbRoot, wantFloat ? 'block' : 'none');
        setAttr(orbRoot, 'data-open', String(popoverOpen));
        setAttr(orbRoot, 'data-boosting', String(boosting));
      }
      if (orbShell) {
        const nextTitle = uiText(
          '单击：一键无损加速 / 拖拽：靠边吸附 / 右键：内存体检卡',
          'Click: Safe Boost / Drag: Snap to edge / Right-click: Details'
        );
        if (orbShell.title !== nextTitle) orbShell.title = nextTitle;
      }
      setText(orbMainVal, boosting ? uiText('清理', 'Clean') : readout);
      setText(
        orbSubVal,
        boosting
          ? '...'
          : (orphansCount > 0 ? uiText(`${orphansCount}残留`, `${orphansCount} orph`) : tone.label)
      );
      if (orbBadge) {
        if (orphansCount > 0) {
          setText(orbBadge, String(orphansCount));
          setDisplay(orbBadge, 'block');
        } else {
          setDisplay(orbBadge, 'none');
        }
      }

      ensureDockPillMounted(wantDock);
      if (dockPillBtn && wantDock) {
        if (lastDockAccent !== tone.color) {
          dockPillBtn.style.setProperty?.('--agy-orb-accent', tone.color);
          lastDockAccent = tone.color;
        }
        if (dockDotEl?.style && dockDotEl.style.background !== tone.color) {
          dockDotEl.style.background = tone.color;
        }
        setText(dockLabelEl, boosting ? uiText('清理中...', 'Cleaning...') : readout);
        if (dockBadgeEl) {
          if (orphansCount > 0) {
            setText(dockBadgeEl, String(orphansCount));
            setDisplay(dockBadgeEl, 'inline-block');
          } else {
            setDisplay(dockBadgeEl, 'none');
          }
        }
      }

      renderPopoverDom();
      const waveKey = `${tone.color}|${targetLevel.toFixed(3)}|${boosting ? 1 : 0}`;
      if (wantFloat) {
        if (waveKey !== lastWaveKey) {
          lastWaveKey = waveKey;
          wakeWave(1.3);
        }
      } else {
        lastWaveKey = '';
      }
    }

    async function refreshSnapshot(force = false) {
      if (!isActive()) return null;
      if (loadingPromise) return loadingPromise;
      const cid = env.currentId?.() || '';
      const p = Promise.resolve(env.request?.('memory.snapshot', {
        conversationId: cid,
        details: visiblePanels > 0 || popoverOpen,
        force
      }, 8000))
        .then(res => {
          if (res?.ok && !disposed) {
            snapshot = res;
            lastError = '';
            notifyChange();
          }
          return res;
        })
        .catch(err => {
          lastError = err?.message || '';
          return null;
        })
        .finally(() => {
          if (loadingPromise === p) loadingPromise = null;
        });
      loadingPromise = p;
      return p;
    }

    function boostSummary(result, text) {
      const parts = [];
      const delta = Number(result.sampledDeltaMb) || 0;
      const orphans = Number(result.killedOrphansCount) || 0;
      const wals = Number(result.checkpointedWalCount) || 0;
      if (delta <= -1) parts.push(text(`采样占用下降 ${Math.abs(delta)} MiB`, `Sampled memory down ${Math.abs(delta)} MiB`));
      if (delta >= 1) parts.push(text(`采样占用上升 ${delta} MiB`, `Sampled memory up ${delta} MiB`));
      if (orphans) parts.push(text(`清理 ${orphans} 个残留进程`, `Reaped ${orphans} orphans`));
      if (wals) parts.push(text(
        `归并 ${wals} 个闲置日志，回收磁盘 ${result.reclaimedWalDiskMb} MiB`,
        `Merged ${wals} idle WALs, recovered ${result.reclaimedWalDiskMb} MiB on disk`
      ));
      return parts.join(text('，', ', ')) || text('未发现可清理的残留进程或闲置日志', 'No reclaimable orphans or idle WALs found');
    }

    async function triggerBoost() {
      if (boosting || !isActive()) return null;
      boosting = true;
      lastError = '';
      notifyChange();
      wakeWave(4.2);

      try {
        try { env.trimClientCaches?.(); } catch {}
        const cid = env.currentId?.() || '';
        const res = await env.request?.('memory.boost', { conversationId: cid }, 15000);
        if (res?.snapshot) snapshot = res.snapshot;
        lastBoostResult = res || null;
        boosting = false;
        notifyChange();

        if (res) showToast(boostSummary(res, uiText), '#10b981');
        return res;
      } catch (err) {
        boosting = false;
        lastError = err?.message || uiText('内存清理失败', 'Memory boost failed');
        notifyChange();
        showToast(lastError, '#ef4444');
        return null;
      }
    }

    async function triggerRestartLs() {
      if (restartingLs || !isActive()) return null;
      const busyNow = env.isLanguageServerBusy?.() !== false;
      restartingLs = true;
      lastError = '';
      notifyChange();

      try {
        const res = await env.request?.('memory.restartLs', { isBusy: busyNow }, 10000);
        const previousPid = res?.lsPid;
        showToast(uiText('正在确认语言管家重启…', 'Waiting for the language server to restart…'), '#10b981');
        clearTimeout(reconnectTimer);
        const deadline = Date.now() + 15_000;
        const checkReconnect = async () => {
          const fresh = await refreshSnapshot(true);
          if (disposed) return;
          const reconnected = Boolean(fresh?.lsPid && fresh.lsPid !== previousPid);
          if (!reconnected && Date.now() < deadline) {
            reconnectTimer = setTimeout(checkReconnect, 2_000);
            return;
          }
          restartingLs = false;
          if (!reconnected) lastError = uiText('暂未检测到语言管家重新启动', 'Language server restart has not been detected');
          notifyChange();
          if (reconnected) showToast(uiText('已检测到新的语言管家进程', 'New language server process detected'), '#10b981');
        };
        reconnectTimer = setTimeout(checkReconnect, 2_000);
        return res;
      } catch (err) {
        restartingLs = false;
        lastError = err?.message || uiText('重启语言管家失败', 'Failed to restart Language Server');
        notifyChange();
        showToast(lastError, '#ef4444');
        return null;
      }
    }

    function ensurePolling() {
      const visible = isActive() && doc?.visibilityState !== 'hidden';
      const details = visible && (visiblePanels > 0 || popoverOpen);
      const indicator = visible && (orbRoot?.style.display === 'block'
        || (dockPillBtn?.style.display === 'inline-flex' && dockPillBtn.isConnected !== false));
      const interval = details ? POLL_DETAILS_MS : indicator ? POLL_INDICATOR_MS : 0;
      if (interval === pollInterval) return;
      if (pollTimer !== null) clearInterval(pollTimer);
      pollTimer = null;
      const refresh = interval && (!pollInterval || interval < pollInterval);
      pollInterval = interval;
      if (!interval) return;
      if (refresh) void refreshSnapshot(true);
      pollTimer = setInterval(() => {
        if (doc?.visibilityState !== 'hidden') void refreshSnapshot();
      }, interval);
    }

    function sync() {
      syncDom();
      ensurePolling();
    }

    function renderSettingsRows(api) {
      const { h, t = s => s, text, Select, UP, XP } = api;
      const options = env.options?.() || {};
      const toggle = api.toggle || ((key, label, description) => h(UP, {
        key,
        label: t(label),
        description,
        descriptionId: description ? `agy-setting-description-${key}` : undefined,
        'data-testid': `agy-setting-row-${key}`,
        rightElement: h(XP, {
          checked: Boolean(options[key]),
          onCheckedChange: value => { void env.change?.({ [key]: value }); },
          'aria-label': t(label),
          'aria-describedby': description ? `agy-setting-description-${key}` : undefined,
          'data-testid': `agy-setting-${key}`
        })
      }));
      return [
        toggle(
          'memoryOrb',
          text('显示 360 风格内存加速球', 'Show Memory Booster Orb'),
          text('实时展示 Antigravity 真实内存水位与残留孤儿进程提醒，单击圆球即可一键执行无损内存清理。', 'Display real-time Antigravity memory level and orphan alerts; click once for safe non-disruptive cleanup.')
        ),
        options.memoryOrb !== false && h(UP, {
          key: 'memoryOrbMode',
          label: text('加速球展示形态', 'Booster display mode'),
          description: text('悬浮加速球支持按住自由拖拽与靠边半隐藏；底栏胶囊则直接嵌进输入框下方状态栏。', 'Floating orb snaps and half-hides at window edges; Docked pill sits cleanly inside the under-composer bar.'),
          'data-testid': 'agy-setting-row-memoryOrbMode',
          rightElement: h(Select, {
            value: options.memoryOrbMode || 'float',
            onChange: mode => { void env.change?.({ memoryOrbMode: mode }); },
            label: text('加速球展示形态', 'Booster display mode'),
            testId: 'agy-memory-orb-mode',
            items: [
              ['float', text('右侧悬浮液态圆球（推荐）', 'Floating liquid orb (recommended)')],
              ['dock', text('输入框底栏胶囊', 'Under-composer pill')]
            ]
          })
        }),
        options.memoryOrb !== false && h(UP, {
          key: 'memoryOrbUnit',
          label: text('圆球中心读数格式', 'Orb readout unit'),
          description: text('选择在球心直接显示实际占用 GB 数，或按健康水位显示百分比。', 'Display actual memory in GB or percentage of healthy budget.'),
          'data-testid': 'agy-setting-row-memoryOrbUnit',
          rightElement: h(Select, {
            value: options.memoryOrbUnit || 'gb',
            onChange: u => { void env.change?.({ memoryOrbUnit: u }); },
            label: text('圆球中心读数格式', 'Orb readout unit'),
            testId: 'agy-memory-orb-unit',
            items: [
              ['gb', text('实际占用 (GB)', 'Actual usage (GB)')],
              ['pct', text('水位百分比 (%)', 'Budget percentage (%)')]
            ]
          })
        }),
        toggle(
          'memoryEcoCss',
          text('省电样式（停用对话等待流光）', 'Eco mode (pause conversation shimmer)'),
          text('对话中的等待状态用静态文字显示。', 'Show the conversation waiting status as static text.')
        ),
        toggle(
          'memoryAutoCleanConsole',
          text('后台自动倾倒调试控制台滞留对象', 'Auto-discard retained CDP console objects'),
          text('每 5 分钟静默清理一次因开启远程调试接口而滞留在 V8 堆中的控制台日志引用，防止长时间挂机内存缓慢爬升。', 'Silently discard retained V8 console log references every 5 minutes so long sessions stay lean.')
        )
      ].filter(Boolean);
    }

    function renderSettingsSection(api) {
      const { h, text, settingsSection, TP } = api;
      return settingsSection(
        text('内存加速与守护', 'Memory Booster & Guard'),
        h(TP, null, ...renderSettingsRows(api))
      );
    }

    function renderPanel(api) {
      const { R, h, t, text, card, Uy, TP, active = true } = api;
      if (R?.useEffect) {
        R.useEffect(() => {
          if (!active) return;
          visiblePanels++;
          ensurePolling();
          return () => {
            visiblePanels--;
            ensurePolling();
          };
        }, [active]);
      }
      const options = env.options?.() || {};
      const snap = snapshot;
      const tone = toneInfo(snap, text);
      const totalMb = Number(snap?.totalMb) || 0;
      const level = snap ? Math.min(0.9, Math.max(0.18, totalMb / DEFAULT_HEALTHY_CAP_MB)) : 0.25;
      const orphans = snap?.orphans || [];
      const topProcs = snap?.topProcesses || [];
      const b = snap?.buckets || {};
      const wals = snap?.walSummary || {};
      const isTurnBusy = env.isLanguageServerBusy?.() !== false;
      const cooldownMs = Number(snap?.lsCooldownRemainingMs) || 0;
      const canRestartLs = Boolean(!restartingLs && !isTurnBusy && snap?.canRestartLs);

      const bigOrbSvg = h('div', {
        style: {
          position: 'relative',
          width: 84,
          height: 84,
          borderRadius: '9999px',
          flex: 'none',
          overflow: 'hidden',
          border: `2px solid ${tone.color}`,
          background: 'color-mix(in srgb, var(--secondary) 55%, transparent)',
          boxShadow: `0 8px 24px rgba(0,0,0,0.16), 0 0 0 4px ${tone.bg}`
        },
        'data-testid': 'agy-memory-panel-sphere'
      },
        h('svg', { viewBox: '0 0 84 84', style: { width: '100%', height: '100%', display: 'block' } },
          h('defs', null,
            h('clipPath', { id: 'agyMemPanelSphereClip' },
              h('circle', { cx: 42, cy: 42, r: 40 }))),
          h('g', { clipPath: 'url(#agyMemPanelSphereClip)' },
            h('path', { d: buildSvgWavePath(84, level, 1.1, 2.6), fill: tone.back, fillOpacity: 0.45 }),
            h('path', { d: buildSvgWavePath(84, level, 0, 3.0), fill: tone.color, fillOpacity: 0.88 }))),
        h('div', {
          style: {
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fff',
            textShadow: '0 1px 4px rgba(0,0,0,0.45)',
            fontVariantNumeric: 'tabular-nums'
          }
        },
          h('span', { style: { fontSize: 18, fontWeight: 700, lineHeight: 1.1 } },
            snap ? formatMemShort(totalMb, options.memoryOrbUnit || 'gb') : '--'),
          h('span', { style: { fontSize: 11, opacity: 0.92, marginTop: 2 } }, tone.label)));

      const breakdownCards = [
        {
          key: 'renderer',
          title: text('界面与内置网页', 'UI & Built-in Browser'),
          mb: b.rendererMb || 0,
          color: '#3b82f6',
          desc: text('Electron 主进程、GPU 加速及多标签网页视图', 'Electron main, GPU compositor, and renderer views')
        },
        {
          key: 'ls',
          title: text('后台语言管家', 'Language Server'),
          mb: b.languageServerMb || 0,
          color: (b.languageServerMb || 0) > 2000 ? '#f59e0b' : '#10b981',
          desc: snap?.lsPid
            ? text(`Go 核心索引与会话服务 (PID ${snap.lsPid})`, `Core Go indexing & session service (PID ${snap.lsPid})`)
            : text('Go 核心索引与自动化定时服务', 'Core Go indexing & scheduled workers')
        },
        {
          key: 'mcp',
          title: text('插件与 MCP 工具', 'Plugins & MCP Servers'),
          mb: b.pluginsMcpMb || 0,
          color: '#8b5cf6',
          desc: text('常驻插件 Sidecar 与已启动的本地 MCP 子进程', 'Active plugin sidecars and local stdio MCP servers')
        },
        {
          key: 'orphans',
          title: orphans.length > 0
            ? text(`可清理残留孤儿 (${orphans.length} 个)`, `Reclaimable Orphans (${orphans.length})`)
            : text('残留孤儿与闲置日志', 'Orphans & Stale WAL Logs'),
          mb: (b.orphansMb || 0) + (wals.staleWalMb || 0),
          color: orphans.length > 0 ? '#ef4444' : '#94a3b8',
          desc: wals.staleCount > 0
            ? text(`含 ${orphans.length} 个无主进程与 ${wals.staleCount} 个闲置 WAL (${wals.staleWalMb} MB)`, `${orphans.length} orphan procs + ${wals.staleCount} idle WALs (${wals.staleWalMb} MB)`)
            : text('上次退出遗留的无主进程与未归并数据库日志', 'Unreaped processes from prior runs and unmerged SQLite WALs')
        }
      ];

      return h('div', { className: 'pt-stack', 'data-testid': 'agy-memory-panel' },
        // 1. Hero Booster Card
        card(
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('h2', { style: { margin: 0, fontSize: 15, fontWeight: 600 } }, text('内存加速与进程体检', 'Memory Booster & Process Health')),
            h('span', {
              style: {
                padding: '2px 8px',
                borderRadius: 9999,
                fontSize: 11,
                fontWeight: 600,
                background: tone.bg,
                color: tone.color
              }
            }, tone.label)),
          h('div', { style: { padding: '4px 16px 16px', display: 'flex', flexDirection: 'column', gap: 14 } },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 16, minWidth: 0 } },
                bigOrbSvg,
                h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                  h('div', { className: 'pt-value', 'data-testid': 'agy-memory-total-value' },
                    snap ? formatMemDetail(totalMb) : text('正在检测...', 'Measuring...')),
                  h('div', { className: 'pt-muted tabular-nums' },
                    snap
                      ? text(
                        `共 ${snap.processCount} 个相关进程（原始 RSS 合计 ${formatMemDetail(snap.rawRssMb)}，已扣除共享框架页虚高）`,
                        `${snap.processCount} processes (raw RSS ${formatMemDetail(snap.rawRssMb)}, calibrated for shared pages)`
                      )
                      : text('正在扫描当前 Antigravity 进程树与闲置会话缓存...', 'Scanning Antigravity process tree and idle session caches...')),
                  lastBoostResult && h('div', {
                    style: { fontSize: 12, color: 'var(--pt-success-text, #10b981)', fontWeight: 500 },
                    'data-testid': 'agy-memory-last-boost'
                  },
                    boostSummary(lastBoostResult, text)))),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                h(Uy, {
                  variant: 'primary',
                  size: 'sm',
                  type: 'button',
                  disabled: boosting,
                  'data-testid': 'agy-memory-panel-boost',
                  onClick: () => { void triggerBoost(); }
                }, boosting ? text('正在无损清理...', 'Optimizing...') : text('一键无损加速', 'One-Click Safe Boost')),
                h(Uy, {
                  variant: 'secondary',
                  size: 'sm',
                  type: 'button',
                  disabled: !canRestartLs,
                  title: isTurnBusy
                    ? text('等待所有会话与后台任务空闲后再重启语言管家', 'All sessions and background tasks must be idle to restart')
                    : (cooldownMs > 0
                      ? text('冷却保护中，防止触发客户端连续重启熔断', 'Cooldown active to prevent max-restart lockouts')
                      : text('不关闭窗口，平滑重启体积膨胀的 language_server', 'Gracefully restart bloated language_server without closing windows')),
                  'data-testid': 'agy-memory-panel-restart-ls',
                  onClick: () => { void triggerRestartLs(); }
                }, restartingLs
                  ? text('正在重连语言管家...', 'Reconnecting...')
                  : (isTurnBusy
                    ? text('深度回血（等待全部空闲）', 'Deep Restart (Waiting for idle)')
                    : (cooldownMs > 0
                      ? text(`深度回血（冷却 ${Math.ceil(cooldownMs / 60000)}m）`, `Deep Restart (${Math.ceil(cooldownMs / 60000)}m)`)
                      : text('深度回血：重启语言管家', 'Restart Language Server')))))),
            lastError && h('div', { role: 'alert', className: 'text-error', style: { fontSize: 12 } }, lastError)),
          h(Uy, {
            variant: 'ghost',
            size: 'sm',
            type: 'button',
            'data-testid': 'agy-memory-panel-refresh',
            onClick: () => { void refreshSnapshot(true); }
          }, t('刷新'))),

        // 2. 4-Bucket Breakdown Grid
        h('div', { className: 'pt-grid2', 'data-testid': 'agy-memory-breakdown-grid' },
          ...breakdownCards.map(item => {
            const pct = totalMb > 0 ? Math.min(100, Math.round((item.mb / totalMb) * 100)) : 0;
            return h('section', { key: item.key, className: 'pt-card', style: { padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 8 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                h('span', { style: { fontSize: 13, fontWeight: 600 } }, item.title),
                h('span', { className: 'tabular-nums', style: { fontSize: 15, fontWeight: 600 } }, formatMemDetail(item.mb))),
              h('div', { className: 'pt-bar' },
                h('span', { className: 'pt-fill', style: { width: `${pct}%`, background: item.color } })),
              h('div', { className: 'pt-muted' }, item.desc));
          })),

        // 3. Orphan Alert List (when orphans exist)
        orphans.length > 0 && card(
          text(`发现 ${orphans.length} 个可安全清理的无主残留进程`, `${orphans.length} Reclaimable Orphaned Processes Detected`),
          h('div', { className: 'pt-table-wrap', style: { padding: '0 16px 14px' } },
            h('table', { className: 'pt-table', 'data-testid': 'agy-memory-orphans-table' },
              h('thead', null,
                h('tr', null,
                  h('th', null, text('进程名称', 'Process')),
                  h('th', null, 'PID'),
                  h('th', null, text('残留原因', 'Reason')),
                  h('th', null, text('已存活', 'Uptime')),
                  h('th', { className: 'numeric' }, text('占用内存', 'Memory')))),
              h('tbody', null,
                ...orphans.map(o => h('tr', { key: o.pid },
                  h('td', { style: { fontWeight: 500 } }, o.name),
                  h('td', { className: 'tabular-nums' }, String(o.pid)),
                  h('td', { className: 'pt-muted' }, o.label),
                  h('td', { className: 'tabular-nums pt-muted' }, o.etime || '-'),
                  h('td', { className: 'numeric tabular-nums', style: { color: '#ef4444', fontWeight: 600 } }, formatMemDetail(o.rssMb)))))))),

        // 4. Top Active Processes Table
        card(
          text('Antigravity 活跃进程内存排行 (Top 10)', 'Top Active Antigravity Processes (Top 10)'),
          topProcs.length === 0
            ? h('div', { className: 'p-6 text-center pt-muted' }, text('暂无进程采样数据', 'No process data yet'))
            : h('div', { className: 'pt-table-wrap', style: { padding: '0 16px 14px' } },
                h('table', { className: 'pt-table', 'data-testid': 'agy-memory-top-table' },
                  h('thead', null,
                    h('tr', null,
                      h('th', null, text('子进程', 'Process')),
                      h('th', null, 'PID'),
                      h('th', null, text('角色说明', 'Role')),
                      h('th', null, text('运行时长', 'Uptime')),
                      h('th', { className: 'numeric' }, text('估算内存', 'Memory')))),
                  h('tbody', null,
                    ...topProcs.map(p => h('tr', { key: p.pid },
                      h('td', { style: { fontWeight: 500 } }, p.name),
                      h('td', { className: 'tabular-nums pt-muted' }, String(p.pid)),
                      h('td', { className: 'pt-muted' }, p.role),
                      h('td', { className: 'tabular-nums pt-muted' }, p.etime || '-'),
                      h('td', { className: 'numeric tabular-nums', style: { fontWeight: 500 } }, formatMemDetail(p.rssMb)))))))),

        // 5. Inline Preferences Card
        card(
          text('加速球与省电策略设置', 'Orb & Power-Saving Preferences'),
          h('div', { style: { padding: '0 16px 16px' } },
            h(TP, null, ...renderSettingsRows(api))))
      );
    }

    return {
      sync,
      refreshSnapshot,
      triggerBoost,
      triggerRestartLs,
      getSnapshot: () => snapshot,
      getLastBoost: () => lastBoostResult,
      renderPanel,
      renderSettingsSection,
      dispose() {
        disposed = true;
        if (pollTimer !== null) clearInterval(pollTimer);
        pollTimer = null;
        pollInterval = 0;
        clearTimeout(toastTimer);
        clearTimeout(reconnectTimer);
        if (rafId && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        for (const fn of cleanups) { try { fn(); } catch {} }
        cleanups.length = 0;
        doc?.documentElement?.removeAttribute?.('data-agy-memory-eco');
        orbRoot?.remove?.();
        toastEl?.remove?.();
        popoverEl?.remove?.();
        dockPillBtn?.remove?.();
        styleEl?.remove?.();
        orbRoot = null;
        toastEl = null;
        popoverEl = null;
        dockPillBtn = null;
        styleEl = null;
        lastWaveKey = '';
        lastPopoverKey = '';
        lastOrbAccent = '';
        lastDockAccent = '';
      }
    };
  };
})();
