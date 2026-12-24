/* حالة الروم: تعيش في متصفح صاحب الروم فقط، وكلمة السر ما تنرسل لأحد قبل نهاية الجولة */
(function (root) {
  'use strict';
  const G = typeof module !== 'undefined' ? require('./game.js') : root.Game;
  const MAX_PLAYERS = 20;

  const limit = n => Math.min(MAX_PLAYERS, Math.max(2, Math.floor(Number(n)) || MAX_PLAYERS));

  // التساهل يتحدد عند إنشاء الروم وما يتغير بعدها
  function create(lang, loose, max) {
    return { lang: lang === 'en' ? 'en' : 'ar', loose: !!loose, max: limit(max), banned: [], phase: 'lobby', players: [], setter: null, round: null, nextId: 1 };
  }

  // يرجّع رقم اللاعب، أو 'full' أو 'kicked'
  function join(st, token, name) {
    if (st.banned.includes(token)) return 'kicked';
    let p = st.players.find(x => x.token === token);
    if (!p) {
      // صاحب الروم دائماً داخل، والحد يحسب المتصلين فقط
      if (st.players.length && st.players.filter(x => x.online).length >= st.max) return 'full';
      if (st.players.length >= MAX_PLAYERS * 2) st.players.splice(st.players.findIndex(x => !x.online), 1);
      p = { id: st.nextId++, token };
      st.players.push(p);
    }
    p.name = String(name || '?').trim().slice(0, 20) || '?';
    p.online = true;
    return p.id;
  }

  // إذا خلصت محاولات كل المتصلين تنتهي الجولة
  function checkSpent(st) {
    const r = st.round;
    if (st.phase !== 'playing') return;
    const guessers = st.players.filter(p => p.online && p.id !== st.setter);
    const spent = r.mode === 'team' ? r.guesses.length >= r.tries : guessers.length > 0 && guessers.every(p => used(r, p.id) >= r.tries);
    if (spent) st.phase = 'over';
  }

  function leave(st, id) {
    const p = st.players.find(x => x.id === id);
    if (p) p.online = false;
    if (st.phase === 'lobby' && st.setter === id) st.setter = null;
  }

  const used = (r, id) => (r.mode === 'each' ? r.guesses.filter(g => g.by === id).length : r.guesses.length);

  function startRound(st, id, m) {
    if (st.phase !== 'lobby' || st.setter !== id) return null;
    const word = G.normalize(m.word);
    const err = G.checkWord(word, st.lang);
    if (err) return err;
    const length = [...word].length;
    const hints = Array.isArray(m.hints) ? m.hints.map(h => String(h).trim().slice(0, 60)) : [];
    if (hints.length !== G.hintCount(length)) return 'emptyHint';
    const tries = Number(m.tries);
    if (!Number.isInteger(tries) || tries < 1 || tries > 50) return 'badTries';
    const extras = (Array.isArray(m.extras) ? m.extras.slice(0, 10) : [])
      .map(e => ({ at: Number(e && e.at), text: String((e && e.text) || '').trim().slice(0, 60) }));
    for (const e of extras) if (!Number.isInteger(e.at) || e.at < 1 || e.at >= tries) return 'badExtraAt';
    for (const h of [...hints, ...extras.map(e => e.text)]) {
      const he = G.checkHint(h, st.lang, word, st.loose);
      if (he) return he;
    }
    extras.sort((a, b) => a.at - b.at);
    st.round = { word, length, hints, extras, tries, mode: m.mode === 'each' ? 'each' : 'team', slots: Array(length).fill(''), guesses: [], winner: null };
    st.phase = 'playing';
    return null;
  }

  // يطبّق أمر لاعب. يرجّع رمز خطأ أو null
  function apply(st, id, m) {
    if (!m || typeof m !== 'object') return null;
    const r = st.round;
    switch (m.type) {
      case 'claim':
        if (st.phase === 'lobby' && st.setter === null) st.setter = id;
        return null;
      case 'release':
        if (st.phase === 'lobby' && (st.setter === id || id === 1)) st.setter = null;
        return null;
      case 'kick': {
        const i = st.players.findIndex(p => p.id === m.id);
        if (id !== 1 || m.id === 1 || i < 0) return null;
        st.banned.push(st.players[i].token);
        st.players.splice(i, 1);
        if (st.setter === m.id && st.phase === 'lobby') st.setter = null;
        checkSpent(st);
        return null;
      }
      case 'max':
        if (id === 1) st.max = limit(m.n);
        return null;
      case 'start':
        return startRound(st, id, m);
      case 'slot': {
        if (st.phase !== 'playing' || id === st.setter) return null;
        const i = Number(m.i), c = G.normalize(m.c);
        if (!Number.isInteger(i) || i < 0 || i >= r.length) return null;
        if (c && ([...c].length !== 1 || !G.isChar(c, st.lang))) return st.lang === 'ar' ? 'onlyAr' : 'onlyEn';
        r.slots[i] = c;
        return null;
      }
      case 'guess': {
        if (st.phase !== 'playing' || id === st.setter || used(r, id) >= r.tries) return null;
        const g = G.normalize(m.text);
        const err = G.checkWord(g, st.lang, r.length);
        if (err) return err;
        if (r.guesses.some(x => G.same(x.text, g, st.loose))) return 'repeat';
        const correct = G.countExact(r.word, g, st.loose);
        r.guesses.push({ by: id, name: (st.players.find(p => p.id === id) || {}).name, text: g, correct });
        if (correct === r.length) { r.winner = id; r.winnerName = r.guesses[r.guesses.length - 1].name; st.phase = 'over'; }
        else checkSpent(st);
        return null;
      }
      case 'end':
        if (st.phase === 'playing' && (id === st.setter || id === 1)) st.phase = 'over';
        return null;
      case 'again':
        if (st.phase === 'over') { st.phase = 'lobby'; st.setter = null; st.round = null; }
        return null;
    }
    return null;
  }

  // ما يراه لاعب معيّن
  function view(st, id) {
    const r = st.round;
    const v = {
      lang: st.lang, loose: st.loose, max: st.max, phase: st.phase, you: id, setter: st.setter,
      players: st.players.map(p => ({ id: p.id, name: p.name, online: p.online })), round: null
    };
    if (!r) return v;
    const over = st.phase === 'over';
    const seesAll = over || id === st.setter;
    const mine = used(r, id);
    v.round = {
      length: r.length, tries: r.tries, mode: r.mode, hints: r.hints, slots: r.slots, guesses: r.guesses,
      left: Math.max(0, r.tries - mine), winner: r.winner, winnerName: r.winnerName,
      extras: r.extras.filter(e => seesAll || mine >= e.at),
      upcoming: seesAll ? [] : r.extras.filter(e => mine < e.at).map(e => e.at),
      word: seesAll ? r.word : null
    };
    return v;
  }

  const api = { create, join, leave, apply, view };
  if (typeof module !== 'undefined') module.exports = api; else root.Room = api;
})(this);
