/* قواعد اللعبة — بدون أي اتصال أو واجهة */
(function (root) {
  'use strict';
  const AR = /^[\u0621-\u063A\u0641-\u064A]$/;
  const EN = /^[A-Z]$/;
  const DIGIT = /^[0-9]$/;
  const MIN_LEN = 2, MAX_LEN = 12;

  // يحذف التشكيل والتطويل، ويحوّل الأرقام العربية إلى 0-9
  function normalize(s) {
    return String(s == null ? '' : s)
      .normalize('NFC')
      .replace(/[\u064B-\u065F\u0670\u0640\u200C-\u200F]/g, '')
      .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x660))
      .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x6F0))
      .replace(/\u06CC/g, 'ي').replace(/\u06A9/g, 'ك')
      .trim().toUpperCase();
  }

  const isChar = (c, lang) => DIGIT.test(c) || (lang === 'ar' ? AR : EN).test(c);

  // null = صالحة، وإلا رمز الخطأ
  function checkWord(word, lang, length) {
    const chars = [...word];
    if (!chars.every(c => isChar(c, lang))) return lang === 'ar' ? 'onlyAr' : 'onlyEn';
    if (length != null) return chars.length === length ? null : 'badLength';
    return chars.length < MIN_LEN || chars.length > MAX_LEN ? 'wordRange' : null;
  }

  const hintCount = len => (len <= 4 ? 3 : len - 1);

  // التساهل: أ إ آ = ا، ؤ = و، ئ = ي، ة = ه
  const LOOSE = { 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ؤ': 'و', 'ئ': 'ي', 'ة': 'ه' };
  const fold = (c, loose) => (loose && LOOSE[c]) || c;
  const same = (a, b, loose) => [...a].map(c => fold(c, loose)).join('') === [...b].map(c => fold(c, loose)).join('');

  // عدد الأحرف الصحيحة في مكانها الصحيح فقط
  function countExact(secret, guess, looseHamza) {
    const s = [...secret], g = [...guess];
    return s.reduce((n, c, i) => n + (g[i] !== undefined && fold(c, looseHamza) === fold(g[i], looseHamza) ? 1 : 0), 0);
  }

  // التلميح: لغة الروم + أرقام ورموز، ولا يحتوي الكلمة نفسها
  function checkHint(text, lang, secret, looseHamza) {
    const t = normalize(text);
    if (!t) return 'emptyHint';
    const letters = [...t].filter(c => /\p{L}/u.test(c));
    if (!letters.every(c => isChar(c, lang))) return lang === 'ar' ? 'onlyAr' : 'onlyEn';
    const f = s => [...s].map(c => fold(c, looseHamza)).join('');
    if (f(t).replace(/\s/g, '').includes(f(secret))) return 'hintHasWord';
    return null;
  }

  const api = { MIN_LEN, MAX_LEN, normalize, isChar, checkWord, checkHint, same, hintCount, countExact };
  if (typeof module !== 'undefined') module.exports = api; else root.Game = api;
})(this);
