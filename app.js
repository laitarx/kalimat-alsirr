/* الواجهة والاتصال: صاحب الروم هو "السيرفر"، والباقي يتصلون به مباشرة (WebRTC عبر PeerJS) */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const PREFIX = 'kalima-sirr-v1-';
  const store = (area) => ({
    get(k) { try { return window[area].getItem(k); } catch { return null; } },
    set(k, v) { try { window[area].setItem(k, v); } catch {} },
    del(k) { try { window[area].removeItem(k); } catch {} }
  });
  const local = store('localStorage'), tab = store('sessionStorage');

  let ui = local.get('ui') === 'en' ? 'en' : 'ar';
  let theme = local.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const t = (k, n) => (I18N[ui][k] || k).replace('{n}', () => n);

  const rand = (n, abc) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => abc[b % abc.length]).join('');
  // هوية اللاعب لكل تبويب: تخليه يرجع لمكانه لو انقطع
  const token = tab.get('token') || rand(24, 'abcdefghijklmnopqrstuvwxyz0123456789');
  tab.set('token', token);

  let peer = null, hostState = null, hostConn = null, view = null, code = '', isHost = false;
  let retryTimer = null, beat = null, lastSeen = 0, toastTimer = null, roundKey = '';
  let solo = false, curtain = false, installPrompt = null;
  const conns = new Map(); // id اللاعب -> اتصال (عند صاحب الروم)

  function toast(msg, ms = 3500) {
    $('toast').textContent = msg; $('toast').hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => ($('toast').hidden = true), ms);
  }

  function applyUi() {
    document.documentElement.lang = ui;
    document.documentElement.dir = ui === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.dataset.theme = theme;
    document.title = t('title');
    document.querySelectorAll('[data-t]').forEach(e => (e.textContent = t(e.dataset.t)));
    document.querySelectorAll('[data-ph]').forEach(e => (e.placeholder = t(e.dataset.ph)));
    document.querySelectorAll('[data-ui]').forEach(b => b.setAttribute('aria-pressed', b.dataset.ui === ui));
    document.querySelectorAll('[data-theme-set]').forEach(b => b.setAttribute('aria-pressed', b.dataset.themeSet === theme));
    document.querySelectorAll('[data-ta]').forEach(b => b.setAttribute('aria-label', t(b.dataset.ta)));
    $('setDark').checked = theme === 'dark';
    hintInputs(); labelExtras(); render();
  }

  /* ---------- الشبكة ---------- */
  function newPeer(id) {
    const opts = window.PEER_OPTIONS || {}; // للاختبار المحلي فقط
    return id ? new Peer(id, opts) : new Peer(opts);
  }

  function shutdown() {
    clearTimeout(retryTimer); clearInterval(beat);
    solo = false; curtain = false;
    const p = peer; peer = null; hostConn = null; conns.clear();
    if (p) p.destroy();
  }

  function host(roomCode, saved, lang, loose, max, attempt = 0) {
    shutdown();
    isHost = true; code = roomCode;
    hostState = saved || Room.create(lang, loose, max);
    hostState.banned = hostState.banned || []; hostState.max = hostState.max || 20;
    hostState.players.forEach(p => (p.online = false));
    const me = Room.join(hostState, token, $('name').value);
    toast(t('connecting'), 15000);
    const p = peer = newPeer(PREFIX + code);
    p.on('open', () => { if (p !== peer) return; $('toast').hidden = true; enter(); broadcast(me); });
    p.on('connection', c => serve(c));
    p.on('disconnected', () => { if (p === peer && !p.destroyed) setTimeout(() => p === peer && !p.destroyed && p.reconnect(), 2000); });
    p.on('error', e => {
      if (p !== peer) return;
      if (e.type === 'unavailable-id' && attempt < 8) {
        // بعد تحديث الصفحة قد يبقى الرمز محجوزاً لثوانٍ
        if (saved) retryTimer = setTimeout(() => host(roomCode, hostState, lang, loose, max, attempt + 1), 2500);
        else host(newCode(), null, lang, loose, max, attempt + 1);
      } else if (!p.open) { toast(t('netError'), 6000); leave(); }
    });
    beat = setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const [id, c] of conns) {
        if (now - c.seen > 20000) { conns.delete(id); c.close(); Room.leave(hostState, id); changed = true; }
        else if (c.open) c.send({ type: 'ping' });
      }
      if (changed) broadcast();
    }, 4000);
  }

  function serve(c) {
    let id = null;
    c.seen = Date.now();
    c.on('data', m => {
      c.seen = Date.now();
      if (!m || typeof m !== 'object') return;
      if (m.type === 'hello') {
        if (typeof m.token !== 'string' || m.token.length < 10 || m.token === token) return;
        id = Room.join(hostState, m.token, m.name);
        if (typeof id !== 'number') { c.send({ type: 'error', code: id }); id = null; return; }
        const old = conns.get(id);
        conns.set(id, c);
        if (old && old !== c) old.close();
        broadcast();
      } else if (id !== null && conns.get(id) === c && m.type !== 'pong') {
        const err = Room.apply(hostState, id, m);
        if (err) c.send({ type: 'error', code: err });
        else {
          if (m.type === 'kick') drop(m.id); if (m.type === 'start') c.send({ type: 'started' }); broadcast(); }
      }
    });
    const gone = () => { if (id !== null && conns.get(id) === c) { conns.delete(id); Room.leave(hostState, id); broadcast(); } };
    c.on('close', gone); c.on('error', gone);
  }

  // يبلّغ المطرود ثم يقطع اتصاله
  function drop(id) {
    const c = conns.get(id);
    if (!c || hostState.players.some(p => p.id === id)) return;
    conns.delete(id);
    if (c.open) c.send({ type: 'kicked' });
    setTimeout(() => c.close(), 600);
  }

  function broadcast() {
    tab.set('host', JSON.stringify({ code, state: hostState }));
    for (const [id, c] of conns) if (c.open) c.send({ type: 'state', view: Room.view(hostState, id) });
    view = Room.view(hostState, hostState.players.find(p => p.token === token).id);
    render();
  }

  function guest(roomCode) {
    shutdown();
    isHost = false; code = roomCode; hostState = null;
    toast(t('connecting'), 15000);
    const p = peer = newPeer();
    p.on('open', () => p === peer && connect());
    p.on('disconnected', () => { if (p === peer && !p.destroyed) setTimeout(() => p === peer && !p.destroyed && p.reconnect(), 2000); });
    p.on('error', e => {
      if (p !== peer) return;
      if (view) return retry();
      toast(t(e.type === 'peer-unavailable' ? 'noRoom' : 'netError'), 7000);
      leave();
    });
    beat = setInterval(() => { if (view && Date.now() - lastSeen > 20000) retry(); }, 4000);
    retryTimer = setTimeout(() => { if (!view && p === peer) { toast(t('netError'), 7000); leave(); } }, 20000);
  }

  function connect() {
    if (!peer || peer.destroyed) return;
    if (hostConn) hostConn.close();
    const c = hostConn = peer.connect(PREFIX + code, { reliable: true });
    c.on('open', () => c.send({ type: 'hello', token, name: $('name').value }));
    c.on('data', m => {
      if (c !== hostConn || !m) return;
      lastSeen = Date.now();
      if (m.type === 'ping') c.send({ type: 'pong' });
      else if (m.type === 'kicked') { leave(); toast(t('kicked'), 6000); }
      else if (m.type === 'state') {
        const first = !view;
        view = m.view; tab.set('guest', code);
        if (first) { clearTimeout(retryTimer); retryTimer = null; $('toast').hidden = true; enter(); }
        render();
      } else if (m.type === 'error') {
        toast(t(m.code));
        if (!view || m.code === 'kicked' || m.code === 'full') leave();
      } else if (m.type === 'started') resetSetup();
    });
    c.on('close', () => c === hostConn && view && retry());
  }

  function retry() {
    if (retryTimer || !peer) return;
    toast(t('reconnecting'), 4000);
    lastSeen = Date.now();
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!peer) return;
      if (peer.disconnected && !peer.destroyed) { peer.reconnect(); setTimeout(connect, 1500); } else connect();
    }, 3000);
  }

  /* ---------- جهاز واحد: 1 = صاحب الكلمة، 2 = الفريق ---------- */
  function playSolo(saved, lang, loose) {
    shutdown();
    solo = true; isHost = false; code = '';
    if (saved) { hostState = saved.state; curtain = saved.curtain; }
    else {
      hostState = Room.create(lang, loose);
      Room.join(hostState, 'setter', t('setterTag'));
      Room.join(hostState, 'team', t('team'));
      Room.apply(hostState, 1, { type: 'claim' });
    }
    enter(); showSolo();
  }

  function showSolo() {
    tab.set('solo', JSON.stringify({ state: hostState, curtain }));
    view = Room.view(hostState, hostState.phase === 'lobby' ? 1 : 2);
    render();
  }

  function send(msg) {
    if (solo) {
      const err = Room.apply(hostState, msg.type === 'slot' || msg.type === 'guess' ? 2 : 1, msg);
      if (err) { toast(t(err)); return err; }
      if (msg.type === 'start') { resetSetup(); curtain = true; }
      if (msg.type === 'again') Room.apply(hostState, 1, { type: 'claim' });
      showSolo();
      return null;
    }
    if (isHost) {
      const err = Room.apply(hostState, view.you, msg);
      if (err) toast(t(err));
      else { if (msg.type === 'start') resetSetup(); if (msg.type === 'kick') drop(msg.id); broadcast(); }
      return err;
    }
    if (hostConn && hostConn.open) { hostConn.send(msg); return null; }
    retry(); return 'offline';
  }

  /* ---------- التنقل ---------- */
  const newCode = () => rand(5, 'ABCDEFGHJKMNPQRSTUVWXYZ23456789');

  function enter() {
    history.replaceState(null, '', solo ? location.pathname : '?room=' + code);
    $('home').hidden = true; $('room').hidden = false;
    $('setAutoLoose').disabled = true;
  }

  function leave() {
    shutdown();
    tab.del('host'); tab.del('guest'); tab.del('solo');
    view = null; hostState = null; isHost = false; roundKey = '';
    history.replaceState(null, '', location.pathname);
    $('home').hidden = false; $('room').hidden = true; $('guessBar').hidden = true;
    $('setAutoLoose').disabled = false;
  }

  function needName() {
    if ($('name').value.trim()) { local.set('name', $('name').value.trim()); return false; }
    toast(t('needName')); $('name').focus(); return true;
  }

  /* ---------- نموذج صاحب الكلمة ---------- */
  const wordLen = () => [...Game.normalize($('word').value)].length;

  function hintInputs() {
    const n = wordLen() >= Game.MIN_LEN ? Game.hintCount(Math.min(wordLen(), Game.MAX_LEN)) : 0;
    const box = $('hintInputs');
    while (box.children.length > n) box.lastChild.remove();
    while (box.children.length < n) { const i = document.createElement('input'); i.maxLength = 60; box.append(i); }
    [...box.children].forEach((i, k) => (i.placeholder = t('hintN', k + 1)));
    $('hintsNeed').hidden = n > 0;
  }

  function addExtra() {
    if ($('extraInputs').children.length >= 10) return;
    const row = document.createElement('div'); row.className = 'extra';
    const at = document.createElement('input'); at.type = 'number'; at.min = 1; at.inputMode = 'numeric';
    const prev = $('extraInputs').lastElementChild;
    at.value = prev ? Number(prev.children[0].value) + 3 : 4;
    const txt = document.createElement('input'); txt.maxLength = 60;
    const del = document.createElement('button'); del.type = 'button'; del.className = 'btn ghost small'; del.textContent = '✕';
    del.onclick = () => row.remove();
    row.append(at, txt, del); $('extraInputs').append(row); labelExtras();
  }

  function labelExtras() {
    [...$('extraInputs').children].forEach(r => { r.children[0].title = t('atTry'); r.children[0].setAttribute('aria-label', t('atTry')); r.children[1].placeholder = t('extraPh'); });
  }

  function resetSetup() { $('setup').reset(); $('extraInputs').textContent = ''; hintInputs(); }

  /* ---------- العرض ---------- */
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const nameOf = (id, was) => (view.players.find(p => p.id === id) || {}).name || was || '?';

  // أصوات لما يصير شي في الجولة (حتى لو من لاعب ثاني)
  let heard = null;
  function sounds() {
    const r = view.round;
    const now = { phase: view.phase, guesses: r ? r.guesses.length : 0, slots: r ? r.slots.join() : '' };
    if (heard) {
      if (now.phase === 'over' && heard.phase === 'playing') Fx.play(r.winner ? 'win' : 'send');
      else if (now.phase === 'playing' && heard.phase === 'lobby') Fx.play('start');
      else if (now.guesses > heard.guesses) Fx.play('send');
      else if (now.slots !== heard.slots && now.phase === 'playing') Fx.play('place');
    }
    heard = now;
  }

  function render() {
    $('guessBar').hidden = true;
    $('curtain').hidden = !(view && curtain);
    document.querySelector('main').classList.toggle('inround', !!view && view.phase !== 'lobby');
    if (!view) { heard = null; return; }
    sounds();
    const { phase, setter, you, round: r, lang } = view;
    const dir = lang === 'ar' ? 'rtl' : 'ltr';
    const amSetter = setter === you;

    $('roomCode').textContent = code;
    for (const e of [document.querySelector('.codecard'), $('invite'), $('countTag'), $('players')]) e.hidden = solo;
    $('soloPrivate').hidden = !solo; $('modeRow').hidden = solo; $('release2').hidden = solo;
    $('roomLangTag').textContent = t(lang === 'ar' ? 'wordsAr' : 'wordsEn') + (view.loose ? ` · ${t('looseTag')}` : '') + (solo ? ` · ${t('soloTag')}` : '');
    $('countTag').textContent = `👥 ${view.players.filter(p => p.online).length}/${view.max}`;
    $('maxRow').hidden = !isHost;
    $('roomMax').value = view.max;
    $('keepOpen').hidden = !isHost;
    $('players').replaceChildren(...view.players.map(p => {
      const li = el('li', (p.id === setter ? 'setter ' : '') + (p.online ? '' : 'off'));
      const stamp = el('span', 'stamp');
      stamp.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="5"/><path d="M3 22c0-6 4-8 9-8s9 2 9 8z"/></svg>';
      const who = el('span', 'who', `${p.id === 1 ? '👑 ' : ''}${p.name}`);
      li.append(stamp, who);
      li.title = [p.name, p.id === you && t('you'), p.id === 1 && t('host'), p.id === setter && t('setterTag'), !p.online && t('offline')].filter(Boolean).join(' · ');
      if (isHost && p.id !== you) {
        const x = el('button', 'kick', '✕');
        x.type = 'button';
        x.setAttribute('aria-label', t('kick', p.name));
        x.onclick = () => { if (confirm(t('kickAsk', p.name))) send({ type: 'kick', id: p.id }); };
        li.append(x);
      }
      return li;
    }));

    $('lobby').hidden = !(phase === 'lobby' && !amSetter);
    $('setup').hidden = !(phase === 'lobby' && amSetter);
    $('play').hidden = phase === 'lobby';
    if (phase === 'lobby') {
      roundKey = '';
      $('lobbyTitle').textContent = setter === null ? t('noSetter') : t('waitSetter', nameOf(setter));
      $('claim').hidden = setter !== null;
      $('release').hidden = !(setter !== null && you === 1);
      for (const i of [$('word'), ...$('hintInputs').children, ...[...$('extraInputs').children].map(x => x.children[1])]) i.dir = dir;
      return;
    }

    const over = phase === 'over';
    $('result').hidden = !over;
    if (over) {
      $('result').className = 'result' + (r.winner ? ' win' : '');
      const spent = r.mode === 'team' ? r.guesses.length >= r.tries : true;
      const msg = r.winner ? t('won', solo ? t('team') : nameOf(r.winner, r.winnerName)) : t(spent ? 'lost' : 'stopped');
      const w = el('span', '', r.word); w.dir = dir;
      $('result').replaceChildren(document.createTextNode(msg), el('span', '', t('theWord') + ':'), w);
    }
    $('lenTag').textContent = t('letters', r.length);
    const hideLeft = over || (amSetter && r.mode === 'each');
    // صاحب الروم يتبدل اسمه مع تغيير لغة الواجهة
    if (solo) hostState.players[1].name = t('team');
    $('leftTag').parentElement.hidden = hideLeft;
    $('leftTag').textContent = `${t(r.mode === 'team' ? 'leftTeam' : 'left', r.left)} / ${r.tries}`;
    $('dots').replaceChildren(...(r.tries <= 14 ? Array.from({ length: r.tries }, (_, i) => el('i', i < r.left ? 'on' : '')) : []));

    const ICONS = ['bulb', 'compass', 'heart', 'eye'];
    const hint = (text, label, ic, cls) => {
      const li = el('li', cls), box = el('span', 'icon'), body = el('div'), s = el('span', 'txt', text);
      box.innerHTML = `<svg class="ic"><use href="#i-${ic}"/></svg>`;
      s.dir = 'auto'; body.append(el('small', '', label), s); li.append(box, body); return li;
    };
    $('hintList').replaceChildren(
      ...r.hints.map((h, i) => hint(h, t('hintN', i + 1), ICONS[i % ICONS.length])),
      ...r.extras.map(e => hint(e.text, `${t('extraHint')} (${e.at})`, 'star', 'extraHint')));
    $('upcoming').textContent = !over && r.upcoming.length ? t('nextHints', r.upcoming.join(ui === 'ar' ? '، ' : ', ')) : '';

    // خانات اللوحة المشتركة (تُبنى مرة لكل جولة حتى ما يضيع مكان الكتابة)
    const key = `${r.length}|${r.hints.join('|')}`;
    if (key !== roundKey) {
      roundKey = key; $('guess').value = '';
      $('slots').replaceChildren(...Array.from({ length: r.length }, (_, i) => {
        const wrap = el('div', 'slotwrap'), inp = el('input', 'slot');
        inp.autocomplete = 'off'; inp.placeholder = '؟'; inp.setAttribute('aria-label', String(i + 1));
        inp.onfocus = () => inp.select();
        inp.oninput = e => {
          if (e.isComposing) return;
          const c = [...Game.normalize(inp.value)].pop() || '';
          inp.value = c;
          if (c && !Game.isChar(c, view.lang)) { inp.value = view.round.slots[i]; return toast(t(view.lang === 'ar' ? 'onlyAr' : 'onlyEn')); }
          send({ type: 'slot', i, c });
          if (c) { const next = $('slots').children[i + 1]; if (next) next.firstChild.focus(); }
        };
        inp.addEventListener('compositionend', () => inp.oninput({}));
        wrap.append(inp, el('small'));
        return wrap;
      }));
    }
    $('slots').dir = dir;
    $('slots').classList.toggle('reveal', over);
    [...$('slots').children].forEach((wrap, i) => {
      const inp = wrap.firstChild;
      inp.value = over ? [...r.word][i] : r.slots[i];
      inp.disabled = over || amSetter;
      wrap.lastChild.textContent = t('letter');
    });
    $('boardHelp').textContent = over ? '' : t(amSetter ? 'boardSetter' : 'boardHelp');

    const count = n => t(n === 0 ? 'c0' : n === 1 ? 'c1' : n === 2 ? 'c2' : n <= 10 ? 'cFew' : 'cMany', n);
    const rows = r.guesses.map((g, i) => {
      const win = g.correct === r.length;
      const cells = el('span', 'cells'); cells.dir = dir;
      cells.append(...[...g.text].map(c => el('b', '', c)));
      const entry = el('div', 'entry'); entry.append(cells, el('small', '', solo ? t('team') : nameOf(g.by, g.name)));
      const li = el('li', win ? 'win' : '');
      li.append(el('span', 'num', String(i + 1)), entry,
        el('span', 'badge ' + (win ? 'win' : g.correct === 0 ? 'none' : g.correct > 1 ? 'many' : ''), win ? t('solved') : count(g.correct)));
      return li;
    });
    const wait = el('li');
    if (over) wait.hidden = true;
    else wait.append(el('span', 'num', String(r.guesses.length + 1)), el('span', '', t('waiting')));
    $('guesses').replaceChildren(...rows, wait);

    $('again').hidden = !over;
    $('end').hidden = over || !(solo || amSetter || you === 1);

    $('guessBar').hidden = over;
    const blocked = amSetter ? t('youSetter') : r.left === 0 ? t('outOfTries') : '';
    $('guessNote').textContent = blocked;
    $('guessRow').hidden = !!blocked;
    $('guess').dir = dir;
    $('guess').placeholder = t('guessPh', r.length);
  }

  /* ---------- الأحداث ---------- */
  const setTheme = v => { theme = v; local.set('theme', v); applyUi(); };
  document.querySelectorAll('[data-ui]').forEach(b => (b.onclick = () => { ui = b.dataset.ui; local.set('ui', ui); applyUi(); }));
  document.querySelectorAll('[data-theme-set]').forEach(b => (b.onclick = () => setTheme(b.dataset.themeSet)));
  $('openSettings').onclick = () => ($('settings').hidden = false);
  $('closeSettings').onclick = () => ($('settings').hidden = true);
  $('settings').onclick = e => { if (e.target === $('settings')) $('settings').hidden = true; };
  addEventListener('keydown', e => e.key === 'Escape' && ($('settings').hidden = true));
  $('setSound').checked = Fx.prefs.sound; $('setVolume').value = Fx.prefs.volume;
  $('setMotion').checked = Fx.prefs.motion; $('setAutoLoose').checked = Fx.prefs.autoLoose;
  $('loose').checked = $('soloLoose').checked = Fx.prefs.autoLoose;
  $('setSound').onchange = () => Fx.set('sound', $('setSound').checked);
  $('setVolume').onchange = () => { Fx.set('volume', Number($('setVolume').value)); Fx.play('place'); };
  $('setMotion').onchange = () => Fx.set('motion', $('setMotion').checked);
  $('setDark').onchange = () => setTheme($('setDark').checked ? 'dark' : 'light');
  $('setAutoLoose').onchange = () => {
    const on = $('setAutoLoose').checked;
    Fx.set('autoLoose', on); $('loose').checked = $('soloLoose').checked = on;
  };
  $('clear').onclick = () => { $('guess').value = ''; $('guess').focus(); };
  $('roomLang').onchange = () => ($('looseRow').hidden = $('roomLang').value !== 'ar');
  $('soloStart').onclick = () => playSolo(null, $('soloLang').value, $('soloLoose').checked);
  $('soloLang').onchange = () => ($('soloLooseRow').hidden = $('soloLang').value !== 'ar');
  $('ready').onclick = () => { curtain = false; showSolo(); };

  /* ---------- التنزيل للعب بدون نت ---------- */
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; });
  $('download').onclick = async () => {
    const note = text => { $('downloadNote').hidden = false; $('downloadNote').textContent = text; };
    const ask = installPrompt; installPrompt = null;
    const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    // نافذة التثبيت لازم تنفتح مباشرة مع الضغطة
    if (ask) ask.prompt();
    note(t('downloading'));
    try {
      await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      note(t('downloaded') + (ask || installed ? '' : ' ' + t(ios ? 'iosHow' : 'otherHow')));
    } catch { note(t('downloadFail')); }
  };
  const net = () => ($('offlineNote').hidden = navigator.onLine);
  addEventListener('online', net); addEventListener('offline', net); net();

  $('create').onclick = () => { if (!navigator.onLine) return toast(t('needNet')); if (!needName()) host(newCode(), null, $('roomLang').value, $('loose').checked, $('maxPlayers').value); };
  $('join').onclick = () => {
    if (!navigator.onLine) return toast(t('needNet'));
    if (needName()) return;
    const c = $('code').value.trim().toUpperCase();
    if (c.length !== 5) return toast(t('needCode'));
    guest(c);
  };
  $('code').onkeydown = e => { if (e.key === 'Enter') $('join').click(); };
  $('leave').onclick = leave;
  $('invite').onclick = async () => {
    const url = location.origin + location.pathname + '?room=' + code;
    try { await navigator.clipboard.writeText(url); toast(t('copied')); } catch { prompt(t('invite'), url); }
  };
  $('roomMax').onchange = () => send({ type: 'max', n: Number($('roomMax').value) });
  $('looseInfo').onclick = () => {
    const open = $('looseHelp').hidden;
    $('looseHelp').hidden = !open; $('looseInfo').setAttribute('aria-expanded', open);
  };
  $('claim').onclick = () => send({ type: 'claim' });
  $('release').onclick = $('release2').onclick = () => send({ type: 'release' });
  $('word').oninput = hintInputs;
  $('addExtra').onclick = addExtra;
  $('setup').onsubmit = e => {
    e.preventDefault();
    const err = Game.checkWord(Game.normalize($('word').value), view.lang);
    if (err) return toast(t(err));
    send({
      type: 'start', word: $('word').value, tries: Number($('tries').value), mode: solo ? 'team' : $('mode').value,
      hints: [...$('hintInputs').children].map(i => i.value),
      extras: [...$('extraInputs').children].map(r => ({ at: Number(r.children[0].value), text: r.children[1].value }))
    });
  };
  $('guessBar').onsubmit = e => {
    e.preventDefault();
    const text = Game.normalize($('guess').value);
    const err = Game.checkWord(text, view.lang, view.round.length);
    if (err) return toast(t(err));
    if (view.round.guesses.some(g => Game.same(g.text, text, view.loose))) return toast(t('repeat'));
    if (!send({ type: 'guess', text })) $('guess').value = '';
    else return;
    $('guess').focus();
  };
  $('again').onclick = () => send({ type: 'again' });
  $('end').onclick = () => send({ type: 'end' });

  /* ---------- البداية (واسترجاع الروم بعد تحديث الصفحة) ---------- */
  for (const s of [$('maxPlayers'), $('roomMax')]) {
    for (let n = 2; n <= 20; n++) s.add(new Option(n, n));
    s.value = 20;
  }
  $('name').value = local.get('name') || '';
  applyUi();
  const param = (new URLSearchParams(location.search).get('room') || '').toUpperCase().slice(0, 5);
  let saved = null;
  try { saved = JSON.parse(tab.get('host')); } catch {}
  let savedSolo = null;
  try { savedSolo = JSON.parse(tab.get('solo')); } catch {}
  if (savedSolo && !param) playSolo(savedSolo);
  else if (saved && saved.code === param) host(saved.code, saved.state);
  else if (param && tab.get('guest') === param) guest(param);
  else if (param) $('code').value = param;
})();
