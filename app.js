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
    $('uiLang').textContent = ui === 'ar' ? 'EN' : 'ع';
    $('theme').textContent = theme === 'dark' ? '☀️' : '🌙';
    hintInputs(); labelExtras(); render();
  }

  /* ---------- الشبكة ---------- */
  function newPeer(id) {
    const opts = window.PEER_OPTIONS || {}; // للاختبار المحلي فقط
    return id ? new Peer(id, opts) : new Peer(opts);
  }

  function shutdown() {
    clearTimeout(retryTimer); clearInterval(beat);
    const p = peer; peer = null; hostConn = null; conns.clear();
    if (p) p.destroy();
  }

  function host(roomCode, saved, lang, loose, attempt = 0) {
    shutdown();
    isHost = true; code = roomCode;
    hostState = saved || Room.create(lang, loose);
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
        if (saved) retryTimer = setTimeout(() => host(roomCode, hostState, lang, loose, attempt + 1), 2500);
        else host(newCode(), null, lang, loose, attempt + 1);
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
        if (id === null) { c.send({ type: 'error', code: 'full' }); return; }
        const old = conns.get(id);
        conns.set(id, c);
        if (old && old !== c) old.close();
        broadcast();
      } else if (id !== null && conns.get(id) === c && m.type !== 'pong') {
        const err = Room.apply(hostState, id, m);
        if (err) c.send({ type: 'error', code: err });
        else { if (m.type === 'start') c.send({ type: 'started' }); broadcast(); }
      }
    });
    const gone = () => { if (id !== null && conns.get(id) === c) { conns.delete(id); Room.leave(hostState, id); broadcast(); } };
    c.on('close', gone); c.on('error', gone);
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
      else if (m.type === 'state') {
        const first = !view;
        view = m.view; tab.set('guest', code);
        if (first) { clearTimeout(retryTimer); retryTimer = null; $('toast').hidden = true; enter(); }
        render();
      } else if (m.type === 'error') {
        toast(t(m.code));
        if (!view) leave();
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

  function send(msg) {
    if (isHost) {
      const err = Room.apply(hostState, view.you, msg);
      if (err) toast(t(err));
      else { if (msg.type === 'start') resetSetup(); broadcast(); }
      return err;
    }
    if (hostConn && hostConn.open) { hostConn.send(msg); return null; }
    retry(); return 'offline';
  }

  /* ---------- التنقل ---------- */
  const newCode = () => rand(5, 'ABCDEFGHJKMNPQRSTUVWXYZ23456789');

  function enter() {
    history.replaceState(null, '', '?room=' + code);
    $('home').hidden = true; $('room').hidden = false;
  }

  function leave() {
    shutdown();
    tab.del('host'); tab.del('guest');
    view = null; hostState = null; isHost = false; roundKey = '';
    history.replaceState(null, '', location.pathname);
    $('home').hidden = false; $('room').hidden = true; $('guessBar').hidden = true;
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
  const nameOf = id => (view.players.find(p => p.id === id) || {}).name || '?';

  function render() {
    $('guessBar').hidden = true;
    if (!view) return;
    const { phase, setter, you, round: r, lang } = view;
    const dir = lang === 'ar' ? 'rtl' : 'ltr';
    const amSetter = setter === you;

    $('roomCode').textContent = code;
    $('roomLangTag').textContent = t(lang === 'ar' ? 'wordsAr' : 'wordsEn') + (view.loose ? ` · ${t('looseTag')}` : '');
    $('roomLooseRow').hidden = !(isHost && lang === 'ar' && phase === 'lobby');
    $('roomLoose').checked = view.loose;
    $('keepOpen').hidden = !isHost;
    $('players').replaceChildren(...view.players.map(p => {
      const marks = [p.id === 1 && '👑', p.id === setter && '🔐'].filter(Boolean).join('');
      const li = el('li', (p.id === setter ? 'setter ' : '') + (p.online ? '' : 'off'), `${marks} ${p.name}${p.id === you ? ` (${t('you')})` : ''}`);
      li.title = [p.id === 1 && t('host'), p.id === setter && t('setterTag'), !p.online && t('offline')].filter(Boolean).join(' · ');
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
      const msg = r.winner ? t('won', nameOf(r.winner)) : t(spent ? 'lost' : 'stopped');
      const w = el('span', '', r.word); w.dir = dir;
      $('result').replaceChildren(document.createTextNode(msg), el('span', '', t('theWord') + ':'), w);
    }
    $('lenTag').textContent = t('letters', r.length);
    $('leftTag').textContent = t(r.mode === 'team' ? 'leftTeam' : 'left', r.left);
    $('leftTag').hidden = over || (amSetter && r.mode === 'each');

    const hint = (text, label, cls) => { const li = el('li', cls); const s = el('span', '', text); s.dir = 'auto'; li.append(el('small', '', label), s); return li; };
    $('hintList').replaceChildren(
      ...r.hints.map((h, i) => hint(h, t('hintN', i + 1))),
      ...r.extras.map(e => hint(e.text, `⭐ ${t('extraHint')} (${e.at})`, 'extraHint')));
    $('upcoming').textContent = !over && r.upcoming.length ? t('nextHints', r.upcoming.join(ui === 'ar' ? '، ' : ', ')) : '';

    // خانات اللوحة المشتركة (تُبنى مرة لكل جولة حتى ما يضيع مكان الكتابة)
    const key = `${r.length}|${r.hints.join('|')}`;
    if (key !== roundKey) {
      roundKey = key; $('guess').value = '';
      $('slots').replaceChildren(...Array.from({ length: r.length }, (_, i) => {
        const inp = el('input'); inp.autocomplete = 'off'; inp.setAttribute('aria-label', String(i + 1));
        inp.onfocus = () => inp.select();
        inp.oninput = e => {
          if (e.isComposing) return;
          const c = [...Game.normalize(inp.value)].pop() || '';
          inp.value = c;
          if (c && !Game.isChar(c, view.lang)) { inp.value = view.round.slots[i]; return toast(t(view.lang === 'ar' ? 'onlyAr' : 'onlyEn')); }
          send({ type: 'slot', i, c });
          if (c) { const next = $('slots').children[i + 1]; if (next) next.focus(); }
        };
        inp.addEventListener('compositionend', () => inp.oninput({}));
        return inp;
      }));
    }
    $('slots').dir = dir;
    $('slots').classList.toggle('reveal', over);
    [...$('slots').children].forEach((inp, i) => {
      inp.value = over ? [...r.word][i] : r.slots[i];
      inp.disabled = over || amSetter;
    });
    $('boardHelp').textContent = over ? '' : t(amSetter ? 'boardSetter' : 'boardHelp');

    $('guesses').replaceChildren(...(r.guesses.length ? [...r.guesses].reverse().map(g => {
      const win = g.correct === r.length;
      const cells = el('span', 'cells'); cells.dir = dir;
      cells.append(...[...g.text].map(c => el('b', '', c)));
      const li = el('li', win ? 'win' : '');
      li.append(cells, el('span', 'who', nameOf(g.by)), el('span', 'score', win ? t('solved') : t('correctN', g.correct)));
      return li;
    }) : [el('li', 'muted', t('noGuesses'))]));

    $('again').hidden = !over;
    $('end').hidden = over || !(amSetter || you === 1);

    $('guessBar').hidden = over;
    const blocked = amSetter ? t('youSetter') : r.left === 0 ? t('outOfTries') : '';
    $('guessNote').textContent = blocked;
    $('guessRow').hidden = !!blocked;
    $('guess').dir = dir;
    $('guess').placeholder = t('guessPh', r.length);
  }

  /* ---------- الأحداث ---------- */
  $('uiLang').onclick = () => { ui = ui === 'ar' ? 'en' : 'ar'; local.set('ui', ui); applyUi(); };
  $('theme').onclick = () => { theme = theme === 'dark' ? 'light' : 'dark'; local.set('theme', theme); applyUi(); };
  $('roomLang').onchange = () => ($('looseRow').hidden = $('roomLang').value !== 'ar');
  $('create').onclick = () => { if (!needName()) host(newCode(), null, $('roomLang').value, $('loose').checked); };
  $('join').onclick = () => {
    if (needName()) return;
    const c = $('code').value.trim().toUpperCase();
    if (c.length !== 5) return toast(t('needCode'));
    guest(c);
  };
  $('code').onkeydown = e => e.key === 'Enter' && $('join').click();
  $('leave').onclick = leave;
  $('invite').onclick = async () => {
    const url = location.origin + location.pathname + '?room=' + code;
    try { await navigator.clipboard.writeText(url); toast(t('copied')); } catch { prompt(t('invite'), url); }
  };
  $('roomLoose').onchange = () => send({ type: 'loose', on: $('roomLoose').checked });
  $('claim').onclick = () => send({ type: 'claim' });
  $('release').onclick = $('release2').onclick = () => send({ type: 'release' });
  $('word').oninput = hintInputs;
  $('addExtra').onclick = addExtra;
  $('setup').onsubmit = e => {
    e.preventDefault();
    const err = Game.checkWord(Game.normalize($('word').value), view.lang);
    if (err) return toast(t(err));
    send({
      type: 'start', word: $('word').value, tries: Number($('tries').value), mode: $('mode').value,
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
    $('guess').focus();
  };
  $('again').onclick = () => send({ type: 'again' });
  $('end').onclick = () => send({ type: 'end' });

  /* ---------- البداية (واسترجاع الروم بعد تحديث الصفحة) ---------- */
  $('name').value = local.get('name') || '';
  applyUi();
  const param = (new URLSearchParams(location.search).get('room') || '').toUpperCase().slice(0, 5);
  let saved = null;
  try { saved = JSON.parse(tab.get('host')); } catch {}
  if (saved && saved.code === param) host(saved.code, saved.state);
  else if (param && tab.get('guest') === param) guest(param);
  else if (param) $('code').value = param;
})();
