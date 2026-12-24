/* حالة الروم: تعيش في متصفح صاحب الروم فقط، وكلمة السر ما تنرسل لأحد قبل نهاية الجولة */
(function (root) {
  'use strict';
  const G = typeof module !== 'undefined' ? require('./game.js') : root.Game;
  const MAX_PLAYERS = 20;

  function create(lang, loose) {
    return { lang: lang === 'en' ? 'en' : 'ar', loose: !!loose, phase: 'lobby', players: [], setter: null, round: null, nextId: 1 };
  }

  function join(st, token, name) {
    let p = st.players.find(x => x.token === token);
    if (!p) {
      if (st.players.length >= MAX_PLAYERS) {
        const i = st.players.findIndex(x => !x.online && x.id !== st.setter && x.id !== 1);
        if (i < 0) return null;
        st.players.splice(i, 1);
      }
      p = { id: st.nextId++, token };
      st.players.push(p);
    }
    p.name = String(name || '?').trim().slice(0, 20) || '?';
    p.online = true;
    return p.id;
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
      case 'loose': // إعداد الروم: يغيّره صاحب الروم بين الجولات فقط
        if (st.phase === 'lobby' && id === 1 && st.lang === 'ar') st.loose = !!m.on;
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
        r.guesses.push({ by: id, text: g, correct });
        if (correct === r.length) { r.winner = id; st.phase = 'over'; }
        else {
          const guessers = st.players.filter(p => p.online && p.id !== st.setter);
          const spent = r.mode === 'team' ? r.guesses.length >= r.tries : guessers.every(p => used(r, p.id) >= r.tries);
          if (spent) st.phase = 'over';
        }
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
      lang: st.lang, loose: st.loose, phase: st.phase, you: id, setter: st.setter,
      players: st.players.map(p => ({ id: p.id, name: p.name, online: p.online })), round: null
    };
    if (!r) return v;
    const over = st.phase === 'over';
    const seesAll = over || id === st.setter;
    const mine = used(r, id);
    v.round = {
      length: r.length, tries: r.tries, mode: r.mode, hints: r.hints, slots: r.slots, guesses: r.guesses,
      left: Math.max(0, r.tries - mine), winner: r.winner,
      extras: r.extras.filter(e => seesAll || mine >= e.at),
      upcoming: seesAll ? [] : r.extras.filter(e => mine < e.at).map(e => e.at),
      word: seesAll ? r.word : null
    };
    return v;
  }

  const api = { create, join, leave, apply, view };
  if (typeof module !== 'undefined') module.exports = api; else root.Room = api;
})(this);
