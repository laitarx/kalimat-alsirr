/* أصوات الورق والأزرار التفاعلية وإعدادات الجهاز */
(() => {
  'use strict';
  const read = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
  const prefs = {
    sound: read('sound', '1') === '1',
    volume: Number(read('volume', '45')),
    motion: read('motion', matchMedia('(prefers-reduced-motion: reduce)').matches ? '0' : '1') === '1',
    autoLoose: read('autoLoose', '0') === '1'
  };
  // لكل حدث عدة تسجيلات حتى ما يتكرر نفس الصوت
  const SETS = {
    tap: ['tap1', 'tap2', 'tap3', 'tap4', 'tap5'], place: ['place1', 'place2', 'place3'],
    send: ['send1', 'send2'], win: ['win'], start: ['start']
  };
  const buffers = {}, last = {};
  let ctx = null, lastAt = 0;

  function unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!ctx) {
      ctx = new AC();
      Object.values(SETS).flat().forEach(async n => {
        try { buffers[n] = await ctx.decodeAudioData(await (await fetch(`sounds/${n}.mp3`)).arrayBuffer()); } catch {}
      });
    }
    if (ctx.state === 'suspended') ctx.resume();
  }

  function play(kind) {
    if (!prefs.sound || !ctx || ctx.state !== 'running') return;
    const now = performance.now();
    if (kind === 'tap' && now - lastAt < 90) return;
    const list = SETS[kind].filter(n => buffers[n] && (SETS[kind].length === 1 || n !== last[kind]));
    if (!list.length) return;
    const name = list[Math.floor(Math.random() * list.length)];
    last[kind] = name; lastAt = now;
    const src = ctx.createBufferSource(), gain = ctx.createGain();
    src.buffer = buffers[name];
    src.playbackRate.value = 0.94 + Math.random() * 0.12;
    gain.gain.value = prefs.volume / 100;
    src.connect(gain).connect(ctx.destination);
    src.start();
  }

  function set(key, value) {
    prefs[key] = value;
    write(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
    document.documentElement.dataset.motion = prefs.motion ? 'on' : 'off';
  }

  document.documentElement.dataset.motion = prefs.motion ? 'on' : 'off';
  addEventListener('pointerdown', unlock, true);
  addEventListener('keydown', unlock, true);
  addEventListener('click', e => {
    const b = e.target.closest('button, input[type=checkbox]');
    if (!b) return;
    if (!b.hasAttribute('data-quiet')) play('tap');
    if (b.tagName === 'BUTTON' && prefs.motion) {
      b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
    }
  }, true);
  window.Fx = { prefs, set, play };
})();
