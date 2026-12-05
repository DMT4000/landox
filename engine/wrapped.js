/* WhatsApp Wrapped engine. One file, runs in Node and in the browser (no dependencies).
 *
 *   parseExport(text)            WhatsApp "Export chat" .txt  -> messages
 *   computeStats(messages, opts) messages -> every number a Wrapped needs (opts: year, tzHours, aliases)
 *   digest(messages, stats)      a compact text an AI can read to write the funny slides
 *   autoStory(stats, lang)       a full slide deck from the numbers alone
 *
 * A message is {t, who, kind, text}. t = unix seconds. Exports carry no time zone, so parseExport stores the
 * wall clock as if it were UTC and computeStats is then called with tzHours = 0.
 * kind: text | link | image | video | gif | audio | sticker | doc | media | poll | deleted | system | other
 * system texts are canonical: 'renamed the group to "X"', 'removed <name>', 'added <name>', 'left'.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Wrapped = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- parse
  const LINE = /^[‎‏﻿]*\[?(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{2,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:[\s  ]*([APap])\.?\s?[Mm]\.?)?\]?(?:\s-\s|\s)(.*)$/;
  const MEDIA = [
    ['sticker', /sticker omitted|sticker omitido|\.webp\b/i],
    ['gif', /GIF omitted|GIF omitido/i],
    ['image', /image omitted|imagen omitida|\.(jpe?g|png)\b.*(file attached|archivo adjunto)|<(attached|adjunto): [^>]*\.(jpe?g|png)>/i],
    ['video', /video omitted|video omitido|\.mp4\b.*(file attached|archivo adjunto)|<(attached|adjunto): [^>]*\.mp4>/i],
    ['audio', /audio omitted|audio omitido|\.(opus|m4a|mp3)\b.*(file attached|archivo adjunto)|<(attached|adjunto): [^>]*\.(opus|m4a|mp3)>/i],
    ['doc', /document omitted|documento omitido/i],
    ['media', /^<(Media omitted|Multimedia omitido|Archivo omitido)>$/i],
    ['deleted', /^(This message was deleted|You deleted this message|Se elimin[oó] este mensaje|Eliminaste este mensaje|Este mensaje fue eliminado)\.?$/i],
    ['poll', /^(POLL|ENCUESTA):/],
  ];
  const Q = '["“”«»\']';
  const SYS = [
    [new RegExp('^(.+?) (?:changed the (?:subject|group name)|cambi[oó] el (?:asunto|nombre del grupo))(?: (?:from|de) ' + Q + '.*?' + Q + ')? (?:to|a) ' + Q + '(.+?)' + Q + '\\.?$', 'i'), (m) => [m[1], 'renamed the group to "' + m[2] + '"']],
    [/^(.+?) (?:removed|elimin[oó] a|expuls[oó] a) (.+?)\.?$/i, (m) => [m[1], 'removed ' + m[2]]],
    [/^(.+?) (?:added|a[ñn]adi[oó] a|agreg[oó] a) (.+?)\.?$/i, (m) => [m[1], 'added ' + m[2]]],
    [/^(.+?) (?:left|sali[oó] del grupo)\.?$/i, (m) => [m[1], 'left']],
  ];
  const clean = (s) => s.replace(/[‎‏‪-‮⁦-⁩﻿]/g, '').trim();
  const YOU = /^(You|Tú|T[uú]|Usted)$/i;
  // a line with no sender that only a group has: created, joined, invited, icon, description, admins, settings, community
  const GROUP_SIGN = /\b(grupo|group|comunidad|community|admin|administrador)\b|te a[ñn]adi[oó]|added you|se uni[oó]|te uniste|joined|invit/i;

  function parseExport(text) {
    const lines = text.split(/\r?\n/);
    const raw = [];
    let monthFirst = false, yearFirst = false;
    for (const line of lines) {
      const m = LINE.exec(line);
      if (m) {
        if (m[1].length === 4) yearFirst = true;
        else if (+m[2] > 12) monthFirst = true;
        raw.push({ m, body: m[8] });
      } else if (raw.length) raw[raw.length - 1].body += '\n' + line;
    }
    const out = [];
    let groupSigns = 0;
    for (const r of raw) {
      const m = r.m;
      let d, mo, y;
      if (yearFirst) { y = +m[1]; mo = +m[2]; d = +m[3]; }
      else if (monthFirst) { mo = +m[1]; d = +m[2]; y = +m[3]; }
      else { d = +m[1]; mo = +m[2]; y = +m[3]; }
      if (y < 100) y += 2000;
      let h = +m[4];
      if (m[7]) { const pm = /p/i.test(m[7]); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
      const t = Date.UTC(y, mo - 1, d, h, +m[5], +(m[6] || 0)) / 1000;
      const body = clean(r.body);
      let sys = null; // system lines have no "Name: " in front of the verb
      for (const [re, fn] of SYS) { const x = re.exec(body); if (x && !x[1].includes(':')) { sys = fn(x); break; } }
      if (sys) { out.push({ t, who: clean(sys[0]), kind: 'system', text: sys[1] }); continue; }
      const i = body.indexOf(': ');
      let who = null, txt = body;
      if (i > 0 && i < 60 && !/[\n]/.test(body.slice(0, i))) { who = clean(body.slice(0, i)); txt = clean(body.slice(i + 2)); }
      if (who === null) { if (GROUP_SIGN.test(body)) groupSigns++; continue; } // other system lines (encryption notice, calls, icon changes) carry nothing for a Wrapped
      let kind = 'text';
      for (const [k, re] of MEDIA) if (re.test(txt)) { kind = k; break; }
      if (kind === 'text' && /^https?:\/\/\S+$/i.test(txt)) kind = 'link';
      if (kind !== 'text' && kind !== 'link' && kind !== 'poll') txt = '';
      out.push({ t, who, kind, text: txt });
    }
    Object.defineProperty(out, 'groupSigns', { value: groupSigns }); // read by computeStats only; each message stays {t, who, kind, text}
    return out;
  }

  // ---------------------------------------------------------------- words
  const STOP = new Set(('que de la el en y a los se no por con para una un lo es me te mi pero si ya como mas más bien hoy esta está ' +
    'qué sí las del al le su sus nos les yo tu tú él ella eso esa ese esto este estos esas esos son ser fue era hay muy tan todo toda ' +
    'todos todas nada algo ahí ahi aqui aquí alla allá cuando donde dónde quien quién cual cuál porque porqué pq xq q k d tb tmb tambien también ' +
    'solo sólo ni o u e ha he has han había habia tiene tienes tengo tener hacer hace hago va vas voy van ir vamos estoy estas estás están ' +
    'estan estamos soy eres somos sea sido puede puedo puedes creo ver vez ahora luego entonces igual así asi mismo otra otro otros uno dos ' +
    'the and to you i it is of that in for my we this be have what just so but are was do not with can get like know will your all on at ' +
    'he she they them his her its an or if from by as am im dont don its thats there here then than too very one about out up got been ' +
    'jaja jajaja jajajaja jajajajaja jaj jajaj jajajaj jeje jsjs lol xd ah oh eh uh ay oe ok okay sale va bueno pues osea ósea ' +
    'omitted omitido multimedia media sticker image imagen audio video gif https http www com').split(/\s+/));
  const LAUGH = /(^|[^a-záéíóúñ])(a*(?:ja|je|ji|ha|js){2,}[jah]*|jaj+a*|lo+l+|lmao+|xd+|kjj+|jjj+)(?![a-záéíóúñ])/i;
  const LAUGH_EMOJI = /[😂🤣💀😭😹]/u;
  const SWEAR = /\b(mierda|mrd|ctm|csm|ptm|pta|puta|puto|conchatumadre|conchasumadre|conchasumare|conchetumare|huev[oó]n(?:es|azo)?|webon|weon|wn|cojudo|cojudazo|cojudez|cabro|carajo|imb[eé]cil|idiota|pendejo|maric[oó]n|rosquete|tarado|estupido|estúpido|verga|pinga|fuck(?:ing)?|shit|bitch|wtf)\b/gi;
  const EMOJI = /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*/gu;
  const WORD = /[a-záéíóúüñ]{3,}/gi;
  const isLaugh = (m) => m.kind === 'text' && m.text.length <= 40 && (LAUGH.test(m.text) || (LAUGH_EMOJI.test(m.text) && m.text.replace(EMOJI, '').trim().length < 6));
  const squash = (w) => w.toLowerCase().replace(/(.)\1{2,}/g, '$1$1');

  function top(map, n, key) {
    const arr = [];
    for (const k in map) arr.push([k, map[k]]);
    arr.sort((a, b) => b[1] - a[1]);
    return arr.slice(0, n).map(([k, v]) => ({ [key || 'k']: k, n: v }));
  }
  const inc = (o, k, by) => { o[k] = (o[k] || 0) + (by === undefined ? 1 : by); };
  const pad = (n) => (n < 10 ? '0' : '') + n;
  const iso = (d) => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());

  // ---------------------------------------------------------------- a chat of exactly two: the two side by side
  const PAIR_PHRASES = ['te amo', 'te quiero', 'te extraño', 'perdón', 'gracias', 'buenos días', 'buenas noches',
    'i love you', 'love you', 'miss you', 'sorry', 'thank you', 'good morning', 'good night'];
  const plainLow = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const saidRe = (k) => new RegExp('(^|[^\\p{L}])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[^\\p{L}])', 'gu');
  // how many times one person typed a phrase: the one count the story's comparisons and their number check share
  const countSaid = (texts, phrase) => { const re = saidRe(plainLow(phrase)); return texts.reduce((c, t) => c + (plainLow(t).match(re) || []).length, 0); };
  function pairStats(chat, names, wall, catchphrases) {
    const reply = {}, dayFirst = {}, seen = new Set();
    for (const n of names) { reply[n] = []; dayFirst[n] = 0; }
    let turn = null; // the first message of the current speaker's turn
    for (const m of chat) {
      const day = iso(wall({ t: m.t - 5 * 3600 })); // a day starts at 05:00: a 01:30 chat belongs to the night before
      if (!seen.has(day)) { seen.add(day); dayFirst[m.who]++; }
      if (!turn || turn.who !== m.who) {
        if (turn && m.t - turn.t < 6 * 3600) reply[m.who].push(m.t - turn.t);
        turn = m;
      }
    }
    const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return Math.round(s[s.length >> 1] / 6) / 10; };
    const texts = {};
    for (const n of names) texts[n] = chat.filter((m) => m.who === n && m.kind === 'text').map((m) => plainLow(m.text));
    const keys = new Map();
    for (const w of [...PAIR_PHRASES, ...catchphrases.filter((c) => c.n >= 5 && c.w.length >= 5).slice(0, 15).map((c) => c.w)]) {
      const k = plainLow(w);
      if (!keys.has(k) && !/^(?:[jah]+|[jeh]+|[xd]+)$/.test(k.replace(/\s/g, ''))) keys.set(k, w);
    }
    const said = [];
    for (const [k, w] of keys) {
      const re = saidRe(k);
      const n = {};
      let tot = 0;
      for (const nm of names) { n[nm] = texts[nm].reduce((c, t) => c + (t.match(re) || []).length, 0); tot += n[nm]; }
      if (tot >= 5) said.push({ w, n, total: tot });
    }
    said.sort((x, y) => y.total - x.total);
    const replyMin = {}, replies = {};
    for (const n of names) { replyMin[n] = median(reply[n]); replies[n] = reply[n].length; }
    return { replyMin, replies, dayFirst, said: said.slice(0, 10).map(({ w, n }) => ({ w, n })) };
  }

  // ---------------------------------------------------------------- stats
  function computeStats(all, opts) {
    opts = opts || {};
    const tz = (opts.tzHours || 0) * 3600;
    const wall = (m) => new Date((m.t + tz) * 1000);
    const lastYear = wall(all[all.length - 1]).getUTCFullYear();
    const year = opts.year || lastYear;
    const skip = new Set(opts.skip || ['Meta AI', '?']);

    const years = {};
    for (const m of all) if (m.kind !== 'system') inc(years, wall(m).getUTCFullYear());
    const msgs = all.filter((m) => wall(m).getUTCFullYear() === year && !skip.has(m.who));
    const chat = msgs.filter((m) => m.kind !== 'system');
    if (!chat.length) throw new Error('no messages in ' + year);

    const P = {};
    const person = (w) => P[w] || (P[w] = { n: 0, words: 0, chars: 0, texts: 0, stickers: 0, media: 0, links: 0, audios: 0, deleted: 0,
      night: 0, morning: 0, questions: 0, caps: 0, laughs: 0, laughsCaused: 0, starters: 0, killers: 0, monologue: 0, swears: 0,
      emojis: 0, mentioned: 0, monthly: new Array(12).fill(0), days: new Set(), w: {}, e: {}, first: null, last: null, gap: 0, gapFrom: null,
      oneWord: 0, longest: 0 });
    const months = new Array(12).fill(0), hours = new Array(24).fill(0), weekdays = new Array(7).fill(0);
    const days = {}, words = {}, emojis = {}, domains = {}, byKind = {}, phrases = {}, phraseWho = {};
    let totalWords = 0;

    // aliases for "who gets named the most"
    const aliases = {};
    const names = [...new Set(chat.map((m) => m.who))];
    for (const nme of names) {
      const base = (opts.aliases && opts.aliases[nme]) || [];
      const first = nme.split(/[\s(]/)[0].toLowerCase();
      aliases[nme] = [...new Set([first, ...base.map((a) => a.toLowerCase())])].filter((a) => a.length >= 3);
    }
    const aliasOf = {};
    for (const nme in aliases) for (const a of aliases[nme]) aliasOf[a] = nme;
    const mentionPairs = {};

    let prev = null, run = 0, longestMsg = null, first = null;
    const SILENCE = 3 * 3600;
    let silence = { s: 0 };
    const laughCredit = new Map(); // index of joke -> {n, who:Set}
    const idxRecent = [];
    chat.forEach((m, i) => {
      const d = wall(m), p = person(m.who), day = iso(d), h = d.getUTCHours();
      p.n++; inc(byKind, m.kind); months[d.getUTCMonth()]++; hours[h]++; weekdays[d.getUTCDay()]++;
      p.monthly[d.getUTCMonth()]++; p.days.add(day);
      const dd = days[day] || (days[day] = { n: 0, who: {} }); dd.n++; inc(dd.who, m.who);
      if (h < 5) p.night++; else if (h < 9) p.morning++;
      if (p.last && m.t - p.last > p.gap) { p.gap = m.t - p.last; p.gapFrom = p.last; }
      if (!p.first) p.first = m.t; p.last = m.t;
      if (m.kind === 'sticker') p.stickers++;
      else if (m.kind === 'image' || m.kind === 'video' || m.kind === 'gif' || m.kind === 'media') p.media++;
      else if (m.kind === 'audio') p.audios++;
      else if (m.kind === 'deleted') p.deleted++;
      if (m.kind === 'link' || /https?:\/\//.test(m.text)) {
        p.links++;
        const dm = /https?:\/\/(?:www\.|m\.|vm\.|vt\.|open\.)?([^\/\s]+)/.exec(m.text); if (dm) inc(domains, dm[1].toLowerCase());
      }
      // conversation starter / killer
      if (prev && m.t - prev.t >= SILENCE) { p.starters++; person(prev.who).killers++; if (m.t - prev.t > silence.s) silence = { s: m.t - prev.t, from: prev.t, to: m.t, killer: prev.who, breaker: m.who }; }
      // monologue
      if (prev && prev.who === m.who && m.t - prev.t < 600) run++; else run = 1;
      if (run > p.monologue) { p.monologue = run; p.monologueT = m.t; }
      if (m.kind === 'text' || m.kind === 'link') {
        const t = m.text;
        if (!first && m.kind === 'text') first = { t: m.t, who: m.who, text: t.slice(0, 200) };
        if (m.kind === 'text') {
          p.texts++; p.chars += t.length;
          if (t.length > p.longest) p.longest = t.length;
          if (!longestMsg || t.length > longestMsg.len) longestMsg = { who: m.who, t: m.t, len: t.length, text: t.slice(0, 600) };
          if (/\?/.test(t)) p.questions++;
          const letters = t.replace(/[^a-záéíóúñA-ZÁÉÍÓÚÑ]/g, '');
          if (letters.length >= 6 && letters === letters.toUpperCase()) p.caps++;
          const sw = t.match(SWEAR); if (sw) p.swears += sw.length;
          const em = t.match(EMOJI); if (em) for (const e of em) { p.emojis++; inc(p.e, e); inc(emojis, e); }
          const ws = t.replace(/https?:\/\/\S+/g, '').match(WORD) || [];
          p.words += ws.length; totalWords += ws.length;
          if (ws.length <= 1) p.oneWord++;
          const seen = new Set();
          for (const w0 of ws) {
            const w = squash(w0);
            if (aliasOf[w] && aliasOf[w] !== m.who && !seen.has(w)) { seen.add(w); person(aliasOf[w]).mentioned++; inc(mentionPairs, m.who + '\u0001' + aliasOf[w]); }
            if (STOP.has(w) || LAUGH.test(w)) continue;
            inc(words, w); inc(p.w, w);
          }
          if (ws.length && ws.length <= 4 && t.length <= 32) {
            const key = squash(t).replace(/[^a-záéíóúüñ0-9 ]/g, '').trim();
            if (key.length >= 2 && !LAUGH.test(key) && !STOP.has(key)) { inc(phrases, key); const pw = phraseWho[key] || (phraseWho[key] = {}); inc(pw, m.who); }
          }
          // laughs: credit the latest non-laugh message by someone else in the last 2 minutes
          if (isLaugh(m)) {
            p.laughs++;
            for (let k = idxRecent.length - 1; k >= 0 && k >= idxRecent.length - 8; k--) {
              const j = idxRecent[k], c = chat[j];
              if (m.t - c.t > 120) break;
              if (c.who !== m.who) { let lc = laughCredit.get(j); if (!lc) laughCredit.set(j, (lc = { n: 0, who: new Set() })); lc.n++; lc.who.add(m.who); break; }
            }
          } else idxRecent.push(i);
        }
      } else if (m.kind !== 'deleted') idxRecent.push(i);
      prev = m;
    });

    // funniest messages
    const funniest = [];
    laughCredit.forEach((lc, j) => {
      const c = chat[j]; person(c.who).laughsCaused += lc.n;
      funniest.push({ i: j, t: c.t, who: c.who, kind: c.kind, text: c.text.slice(0, 300), laughs: lc.n, laughers: lc.who.size });
    });
    funniest.sort((a, b) => b.laughers - a.laughers || b.laughs - a.laughs);

    // reply adjacency -> duos
    const pair = {};
    for (let i = 1; i < chat.length; i++) {
      const a = chat[i - 1], b = chat[i];
      if (a.who !== b.who && b.t - a.t <= 120) inc(pair, [a.who, b.who].sort().join('\u0001'));
    }
    const duos = top(pair, 12).map((x) => { const [a, b] = x.k.split('\u0001'); return { a, b, n: x.n }; });

    // days: busiest, streak, active
    const dayKeys = Object.keys(days).sort();
    let busiest = null;
    for (const k of dayKeys) if (!busiest || days[k].n > busiest.n) busiest = { date: k, n: days[k].n, who: top(days[k].who, 3, 'name') };
    const topDays = dayKeys.map((k) => ({ date: k, n: days[k].n, who: top(days[k].who, 3, 'name') })).sort((a, b) => b.n - a.n).slice(0, 12);
    let streak = { n: 0 }, cur = 0, curFrom = null, prevDay = null;
    for (const k of dayKeys) {
      const t = Date.parse(k + 'T00:00:00Z') / 86400000;
      if (prevDay !== null && t - prevDay === 1) cur++; else { cur = 1; curFrom = k; }
      if (cur > streak.n) streak = { n: cur, from: curFrom, to: k };
      prevDay = t;
    }
    const from = wall(chat[0]), to = wall(chat[chat.length - 1]);
    const daysTotal = Math.round((Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate()) - Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())) / 86400000) + 1;

    // peak hour (most messages in any 60-minute window)
    let peak = { n: 0 }, lo = 0;
    for (let hi = 0; hi < chat.length; hi++) {
      while (chat[hi].t - chat[lo].t > 3600) lo++;
      if (hi - lo + 1 > peak.n) peak = { n: hi - lo + 1, t: chat[lo].t };
    }

    // people: finalize
    const total = chat.length;
    const people = {};
    const order = Object.keys(P).sort((a, b) => P[b].n - P[a].n);
    for (const nme of order) {
      const p = P[nme];
      const sig = [];
      for (const w in p.w) {
        if (p.w[w] < Math.max(6, p.words / 2500) || aliasOf[w]) continue;
        const lift = (p.w[w] / p.words) / (words[w] / totalWords);
        if (lift >= 1.8) sig.push([w, lift * Math.log(p.w[w]), p.w[w]]);
      }
      sig.sort((a, b) => b[1] - a[1]);
      people[nme] = {
        n: p.n, share: p.n / total, words: p.words, avgLen: p.texts ? Math.round(p.chars / p.texts * 10) / 10 : 0,
        stickers: p.stickers, media: p.media, links: p.links, audios: p.audios, deleted: p.deleted,
        night: p.night, morning: p.morning, questions: p.questions, caps: p.caps, swears: p.swears, emojis: p.emojis,
        laughs: p.laughs, laughsCaused: p.laughsCaused, funnyRate: p.n ? Math.round(p.laughsCaused / p.n * 1000) / 10 : 0,
        starters: p.starters, killers: p.killers, monologue: p.monologue, monologueT: p.monologueT, mentioned: p.mentioned,
        oneWordShare: p.texts ? Math.round(p.oneWord / p.texts * 100) : 0, longest: p.longest,
        activeDays: p.days.size, monthly: p.monthly, first: p.first, last: p.last,
        gapDays: Math.round(p.gap / 8640) / 10, gapFrom: p.gapFrom,
        topWords: top(p.w, 12, 'w'), topEmoji: top(p.e, 5, 'e'), signature: sig.slice(0, 10).map((s) => ({ w: s[0], n: s[2] })),
      };
    }
    const rank = (key, n, minN) => order.filter((x) => people[x].n >= (minN || 0)).map((x) => ({ name: x, n: people[x][key] }))
      .sort((a, b) => b.n - a.n).slice(0, n || 5);
    const rate = (key, n, minN) => order.filter((x) => people[x].n >= (minN || 200)).map((x) => ({ name: x, n: Math.round(people[x][key] / people[x].n * 1000) / 10 }))
      .sort((a, b) => b.n - a.n).slice(0, n || 5);

    // a chat of two: the whole export, every year, has exactly two writers and nothing of a group (no add, kick, leave,
    // rename, no sender-less group line). When in doubt it is a group.
    const writersEver = new Set(all.filter((m) => m.kind !== 'system' && !skip.has(m.who)).map((m) => m.who));
    const isTwo = order.length === 2 && writersEver.size === 2 && !all.some((m) => m.kind === 'system') && !all.groupSigns;
    const sys = msgs.filter((m) => m.kind === 'system');
    const renames = [], kicks = [], adds = [];
    for (const m of sys) {
      let x;
      if ((x = /^renamed the group to "(.*)"$/.exec(m.text))) renames.push({ t: m.t, who: m.who, name: x[1] });
      else if ((x = /^removed (.+)$/.exec(m.text))) kicks.push({ t: m.t, who: m.who, target: x[1] });
      else if ((x = /^added (.+)$/.exec(m.text))) adds.push({ t: m.t, who: m.who, target: x[1] });
    }
    const catch_ = top(phrases, 40, 'w').map((x) => ({ w: x.w, n: x.n, by: top(phraseWho[x.w], 1, 'name')[0] }));
    const mentionTop = top(mentionPairs, 15).map((x) => { const [a, b] = x.k.split('\u0001'); return { from: a, about: b, n: x.n }; });

    return {
      meta: { year, tzHours: opts.tzHours || 0, from: chat[0].t, to: chat[chat.length - 1].t, people: order },
      totals: { messages: total, words: totalWords, byKind, daysActive: dayKeys.length, daysTotal, perDay: Math.round(total / dayKeys.length) },
      years: Object.keys(years).sort().map((y) => ({ y: +y, n: years[y] })),
      months, hours, weekdays, busiest, topDays, streak, peak, silence, first, longestMsg,
      people,
      ranks: {
        messages: rank('n', 20), words: rank('words'), stickers: rank('stickers'), media: rank('media'), links: rank('links'), audios: rank('audios'),
        deleted: rank('deleted'), night: rank('night'), morning: rank('morning'), laughs: rank('laughs'), laughsCaused: rank('laughsCaused'),
        funnyRate: order.filter((x) => people[x].n >= 200).map((x) => ({ name: x, n: people[x].funnyRate })).sort((a, b) => b.n - a.n).slice(0, 5),
        starters: rank('starters'), killers: rank('killers'), monologue: rank('monologue'), swears: rank('swears'), swearRate: rate('swears'),
        questions: rate('questions'), caps: rank('caps'), emojis: rank('emojis'), mentioned: rank('mentioned'),
        avgLen: order.filter((x) => people[x].n >= 200).map((x) => ({ name: x, n: people[x].avgLen })).sort((a, b) => b.n - a.n).slice(0, 5),
        shortest: order.filter((x) => people[x].n >= 200).map((x) => ({ name: x, n: people[x].avgLen })).sort((a, b) => a.n - b.n).slice(0, 5),
        ghost: order.filter((x) => people[x].n >= 20).map((x) => ({ name: x, n: people[x].gapDays })).sort((a, b) => b.n - a.n).slice(0, 5),
        activeDays: rank('activeDays'),
      },
      funniest: funniest.slice(0, 60), duos, mentionTop,
      words: top(words, 80, 'w'), emojis: top(emojis, 20, 'e'), domains: top(domains, 12, 'd'), catchphrases: catch_,
      renames, kicks, adds,
      ...(isTwo ? { pair: pairStats(chat, order, wall, catch_) } : {}),
    };
  }

  // ---------------------------------------------------------------- digest for an AI
  function digest(all, stats, maxChars) {
    maxChars = maxChars || 60000;
    const tz = stats.meta.tzHours * 3600, year = stats.meta.year;
    const wall = (t) => new Date((t + tz) * 1000);
    const stamp = (t) => { const d = wall(t); return pad(d.getUTCDate()) + '/' + pad(d.getUTCMonth() + 1) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
    const chat = all.filter((m) => m.kind !== 'system' && wall(m.t).getUTCFullYear() === year);
    const line = (m) => stamp(m.t) + ' ' + m.who + ': ' + (m.kind === 'text' || m.kind === 'link' ? m.text.replace(/\n/g, ' / ').slice(0, 220) : '<' + m.kind + '>');
    const out = [];
    const s = stats, R = s.ranks;
    out.push('# NUMBERS (' + year + ')');
    out.push('messages ' + s.totals.messages + ' · active days ' + s.totals.daysActive + '/' + s.totals.daysTotal + ' · busiest day ' + s.busiest.date + ' (' + s.busiest.n + ')');
    out.push('by person: ' + R.messages.map((x) => x.name + ' ' + x.n).join(', '));
    for (const k of ['laughsCaused', 'laughs', 'night', 'stickers', 'links', 'deleted', 'starters', 'killers', 'swears', 'mentioned', 'ghost', 'avgLen', 'shortest'])
      out.push(k + ': ' + R[k].map((x) => x.name + ' ' + x.n).join(', '));
    out.push('duos: ' + s.duos.slice(0, 6).map((d) => d.a + '+' + d.b + ' ' + d.n).join(', '));
    const other = s.pair ? (n) => s.meta.people.find((x) => x !== n) : null; // two people: each one's share, never the total under one name
    out.push('catchphrases: ' + s.catchphrases.slice(0, 30).map((c) => '"' + c.w + '" ×' + c.n + ' (' + (other ? c.by.name + ' ' + c.by.n + ', ' + other(c.by.name) + ' ' + (c.n - c.by.n) : c.by.name) + ')').join(', '));
    out.push('top words: ' + s.words.slice(0, 50).map((w) => w.w + ' ' + w.n).join(', '));
    if (s.renames.length) out.push('group renames: ' + s.renames.map((r) => stamp(r.t).slice(0, 5) + ' "' + r.name + '" by ' + r.who).join(' | '));
    if (s.kicks.length) out.push('kicked: ' + s.kicks.map((r) => stamp(r.t).slice(0, 5) + ' ' + r.who + ' removed ' + r.target).join(' | '));
    out.push('\n# SIGNATURE WORDS PER PERSON');
    for (const nme of s.meta.people) if (s.people[nme].n >= 50) out.push(nme + ': ' + s.people[nme].signature.map((w) => w.w + '×' + w.n).join(', '));
    let used = out.join('\n').length;
    const budget = maxChars - used;
    // 55% funniest exchanges with context, 20% busiest days, 25% per-person samples
    out.push('\n# MOMENTS THAT GOT THE MOST LAUGHS (with the lines around them)');
    let b = budget * 0.55, seenI = new Set();
    for (const f of s.funniest) {
      if (b <= 0) break;
      if ([...seenI].some((x) => Math.abs(x - f.i) < 12)) continue;
      seenI.add(f.i);
      const chunk = chat.slice(Math.max(0, f.i - 5), f.i + 4).map(line).join('\n') + '\n--';
      b -= chunk.length; out.push(chunk);
    }
    out.push('\n# THE BUSIEST DAYS (opening lines of each)');
    b = budget * 0.2;
    for (const d of s.topDays.slice(0, 6)) {
      if (b <= 0) break;
      const dayMsgs = chat.filter((m) => iso(wall(m.t)) === d.date && (m.kind === 'text') && m.text.length > 12);
      const step = Math.max(1, Math.floor(dayMsgs.length / 18));
      const chunk = '## ' + d.date + ' (' + d.n + ' messages)\n' + dayMsgs.filter((_, i) => i % step === 0).slice(0, 18).map(line).join('\n');
      b -= chunk.length; out.push(chunk);
    }
    out.push('\n# HOW EACH PERSON WRITES (their longer lines, spread over the year)');
    b = budget * 0.25;
    const ppl = s.meta.people.filter((n) => s.people[n].n >= 30);
    const per = b / ppl.length;
    for (const nme of ppl) {
      const mine = chat.filter((m) => m.who === nme && m.kind === 'text' && m.text.length >= 25 && m.text.length <= 200);
      const step = Math.max(1, Math.floor(mine.length / 14));
      let chunk = '## ' + nme + '\n', i = 0;
      while (i < mine.length && chunk.length < per) { chunk += line(mine[i]) + '\n'; i += step; }
      out.push(chunk);
    }
    // whatever room is left: short stretches of conversation spread evenly over the year, so the sagas can be followed
    const room = maxChars - out.join('\n').length - 200;
    const texts = chat.filter((m) => m.kind === 'text' || m.kind === 'link');
    if (room > 3000 && texts.length > 50) {
      out.push('\n# THE YEAR IN ORDER (short stretches of conversation, spread over the year)');
      const stretch = 8, avg = 70, n = Math.max(1, Math.floor(room / (stretch * avg + 4)));
      const gap = Math.max(stretch, Math.floor(texts.length / n));
      let left = room;
      for (let i = 0; i < texts.length && left > 0; i += gap) {
        const chunk = texts.slice(i, i + stretch).map(line).join('\n') + '\n--';
        left -= chunk.length + 1; out.push(chunk);
      }
    }
    return out.join('\n');
  }

  // ---------------------------------------------------------------- story from numbers alone
  const L = {
    es: {
      months: ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'],
      monthsLong: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
      cover: 'Wrapped', coverSub: 'El año del grupo, en números.', start: 'Empecemos',
      msgs: 'mensajes', msgsK: 'Este año se escribieron', msgsSub: (a, b) => 'Eso es ' + a + ' al día, ' + b + ' días de 365 con alguien hablando.',
      record: (y) => 'Su mejor año desde ' + y + '.', years: 'El grupo, año por año',
      who: 'Quién no se calla', whoSub: (n, p) => n + ' escribió el ' + p + '% de todo.',
      month: 'El mes que explotó', hour: 'A qué hora vive el grupo', hourSub: (h) => 'La hora pico: ' + h + ':00.',
      day: 'El día más intenso', daySub: (n, w) => n + ' mensajes en un solo día. Culpables: ' + w + '.',
      night: 'Los que no duermen', nightSub: 'Mensajes entre 12 y 5 de la mañana.',
      funny: 'El que más hace reír', funnySub: 'Risas que llegaron justo después de sus mensajes.',
      laugh: 'El público más fácil', laughSub: 'Veces que escribió solo para reírse.',
      sticker: 'Rey del sticker', stickerSub: 'Para qué escribir si existe un sticker.', swearsSub: 'Lisuras contadas, una por una.', then: 'Después vienen', uLaughs: 'risas causadas', links: 'Proveedor oficial de links', deleted: 'El arrepentido', deletedSub: 'Mensajes eliminados. Nunca sabremos.',
      starter: 'El que revive el grupo', starterSub: 'Veces que rompió 3+ horas de silencio.', killer: 'El que mata la conversación', killerSub: 'Después de su mensaje: nadie, por 3+ horas.',
      ghost: 'El fantasma', ghostSub: 'Días seguidos sin escribir una palabra.', swears: 'Boca sucia del año', mentioned: 'El más nombrado', mentionedSub: 'Veces que otros escribieron su nombre.',
      duo: 'El dúo del año', duoSub: (n) => n + ' veces se respondieron al toque.',
      words: 'Las palabras del grupo', phrases: 'Frases del año', mono: 'Monólogo del año', monoSub: (n) => n + ' mensajes seguidos. Sin que nadie responda.',
      renames: 'Los nombres del grupo', firstK: 'El primer mensaje del año', longK: 'El testamento del año', longSub: (n) => n + ' caracteres en un solo mensaje.',
      streak: 'Racha más larga', streakU: 'días seguidos hablando', silenceK: 'El silencio más largo', silenceU: 'horas sin un solo mensaje', silenceSub: (k, b) => 'Lo mató ' + k + '. Lo revivió ' + b + '.',
      guessK: '¿Quién lo dijo?', guessAfter: (n) => n + ' se rieron después.',
      summary: 'El resumen', sumTop: 'Top 5', end: 'Nos vemos en', times: 'veces', days: 'días', card: (n, p) => n + ' mensajes · ' + p + '% del grupo',
      cardStats: ['Mensajes', 'Hora favorita', 'Stickers', 'Risas causadas', 'Su palabra'],
      two: { // a chat of exactly two people: the two of them side by side, never «el grupo»
        coverSub: 'Su año, en números.', years: 'Ustedes, año por año', hour: 'A qué hora hablan', night: 'Quién no duerme',
        starter: 'Quién escribe primero', starterSub: 'Veces que rompió 3+ horas de silencio.', killer: 'Quién tiene la última palabra',
        killerSub: 'Después de su mensaje: silencio, por 3+ horas.', mentionedSub: 'Veces que el otro escribió su nombre.',
        words: 'Sus palabras', monoSub: (n) => n + ' mensajes seguidos. Sin que el otro responda.', vs: (n, v) => n + ': ' + v + '.',
        saidSub: 'Veces que lo escribió cada uno.', dayFirst: 'Quién dice hola primero', dayFirstSub: 'Días en que escribió el primer mensaje.',
        slow: 'Quién contesta más lento', slowSub: 'Minutos que tarda en responder, en una respuesta típica.', min: 'min', sumTop: 'Ustedes dos',
      },
    },
    en: {
      months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
      monthsLong: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
      cover: 'Wrapped', coverSub: 'The group’s year, in numbers.', start: 'Let’s go',
      msgs: 'messages', msgsK: 'This year you all sent', msgsSub: (a, b) => 'That is ' + a + ' a day, with someone talking on ' + b + ' days of 365.',
      record: (y) => 'Your best year since ' + y + '.', years: 'The group, year by year',
      who: 'Who never shuts up', whoSub: (n, p) => n + ' wrote ' + p + '% of everything.',
      month: 'The month it exploded', hour: 'When the group is alive', hourSub: (h) => 'Peak hour: ' + h + ':00.',
      day: 'The most intense day', daySub: (n, w) => n + ' messages in one day. Blame: ' + w + '.',
      night: 'The ones who don’t sleep', nightSub: 'Messages between midnight and 5 am.',
      funny: 'Funniest of the year', funnySub: 'Laughs that arrived right after their messages.',
      laugh: 'Easiest audience', laughSub: 'Times they wrote just to laugh.',
      sticker: 'Sticker royalty', stickerSub: 'Why type when a sticker exists.', swearsSub: 'Swear words, counted one by one.', then: 'Then come', uLaughs: 'laughs caused', links: 'Official link supplier', deleted: 'The one with regrets', deletedSub: 'Deleted messages. We will never know.',
      starter: 'The one who revives the chat', starterSub: 'Times they broke 3+ hours of silence.', killer: 'The conversation killer', killerSub: 'After their message: nobody, for 3+ hours.',
      ghost: 'The ghost', ghostSub: 'Days in a row without a word.', swears: 'Dirtiest mouth', mentioned: 'Most talked about', mentionedSub: 'Times others typed their name.',
      duo: 'Duo of the year', duoSub: (n) => 'They answered each other ' + n + ' times within two minutes.',
      words: 'The group’s words', phrases: 'Phrases of the year', mono: 'Monologue of the year', monoSub: (n) => n + ' messages in a row. With nobody answering.',
      renames: 'The group’s names', firstK: 'First message of the year', longK: 'The essay of the year', longSub: (n) => n + ' characters in a single message.',
      streak: 'Longest streak', streakU: 'days in a row talking', silenceK: 'The longest silence', silenceU: 'hours without one message', silenceSub: (k, b) => k + ' killed it. ' + b + ' brought it back.',
      guessK: 'Who said it?', guessAfter: (n) => n + ' people laughed right after.',
      summary: 'The summary', sumTop: 'Top 5', end: 'See you in', times: 'times', days: 'days', card: (n, p) => n + ' messages · ' + p + '% of the group',
      cardStats: ['Messages', 'Favourite hour', 'Stickers', 'Laughs caused', 'Their word'],
      two: {
        coverSub: 'Your year, in numbers.', years: 'You two, year by year', hour: 'When you talk', night: 'Who doesn’t sleep',
        starter: 'Who texts first', starterSub: 'Times they broke 3+ hours of silence.', killer: 'Who gets the last word',
        killerSub: 'After their message: silence, for 3+ hours.', mentionedSub: 'Times the other typed their name.',
        words: 'Your words', monoSub: (n) => n + ' messages in a row. With no answer.', vs: (n, v) => n + ': ' + v + '.',
        saidSub: 'Times each of you typed it.', dayFirst: 'Who says hi first', dayFirstSub: 'Days they sent the first message.',
        slow: 'Who answers slower', slowSub: 'Minutes to answer, in a typical reply.', min: 'min', sumTop: 'You two',
      },
    },
  };

  function autoStory(stats, lang, title) {
    const base = L[lang] || L.es, s = stats, R = s.ranks, y = s.meta.year;
    const two = s.meta.people.length === 2 && s.pair, T = two ? Object.assign({}, base, base.two) : base;
    const fmt = (n) => Math.round(n).toLocaleString(lang === 'en' ? 'en-US' : 'es-PE');
    const dstr = (iso_) => { const [, m, d] = iso_.split('-'); return +d + ' ' + T.monthsLong[+m - 1]; };
    const tzs = s.meta.tzHours * 3600;
    const tstr = (t) => { const d = new Date((t + tzs) * 1000); return d.getUTCDate() + ' ' + T.months[d.getUTCMonth()] + ', ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
    const items = (arr, unit) => arr.filter((x) => x.n > 0).map((x) => ({ name: x.name, value: x.n, unit }));
    const S = [];
    const people = s.meta.people.filter((n) => s.people[n].n >= 20);
    S.push({ type: 'cover', title: title || 'WhatsApp', big: T.cover + ' ' + y, sub: T.coverSub });
    const best = s.years.slice().sort((a, b) => b.n - a.n)[0];
    S.push({ type: 'stat', kicker: T.msgsK, value: s.totals.messages, unit: T.msgs, sub: T.msgsSub(fmt(s.totals.perDay), s.totals.daysActive) + (best.y === y && s.years.length > 2 ? ' ' + T.record(s.years[0].y) : '') });
    if (s.years.length > 2) S.push({ type: 'bars', kicker: T.years, labels: s.years.map((x) => String(x.y).slice(2)), values: s.years.map((x) => x.n), hi: s.years.findIndex((x) => x.y === y) });
    if (s.first) S.push({ type: 'quote', kicker: T.firstK, lines: [{ who: s.first.who, text: s.first.text, time: tstr(s.first.t) }] });
    const mx = s.months.indexOf(Math.max(...s.months));
    S.push({ type: 'bars', kicker: T.month, title: T.monthsLong[mx], labels: T.months, values: s.months, hi: mx });
    const hx = s.hours.indexOf(Math.max(...s.hours));
    S.push({ type: 'bars', kicker: T.hour, labels: s.hours.map((_, i) => (i % 6 === 0 ? String(i) : '')), values: s.hours, hi: hx, sub: T.hourSub(hx) });
    S.push({ type: 'stat', kicker: T.day, value: s.busiest.n, unit: dstr(s.busiest.date), sub: T.daySub(fmt(s.busiest.n), s.busiest.who.map((w) => w.name).join(', ')) });
    S.push({ type: 'rank', kicker: T.who, items: items(R.messages.slice(0, 5)), sub: T.whoSub(R.messages[0].name, Math.round(s.people[R.messages[0].name].share * 100)) });
    if (two) {
      const vs = (o, unit) => Object.keys(o).filter((n) => o[n] !== null).map((n) => ({ name: n, value: o[n], unit })).sort((a, b) => b.value - a.value);
      s.pair.said.slice(0, 3).forEach((x) => S.push({ type: 'rank', kicker: '«' + x.w + '»', items: vs(x.n), sub: T.saidSub }));
      S.push({ type: 'rank', kicker: T.dayFirst, items: vs(s.pair.dayFirst), sub: T.dayFirstSub });
      const slow = vs(s.pair.replyMin, T.min);
      if (slow.length === 2) S.push({ type: 'rank', kicker: T.slow, items: slow, sub: T.slowSub });
    }
    const g = two ? [] : s.funniest.filter((f) => f.kind === 'text' && f.text.length >= 15 && f.text.length <= 140).slice(0, 3)
      .map((f) => ({ type: 'guess', kicker: T.guessK, quote: f.text, options: [f.who, ...people.filter((n) => n !== f.who).sort(() => Math.random() - 0.5).slice(0, 3)].sort(() => Math.random() - 0.5), answer: f.who, reveal: tstr(f.t) + ' · ' + T.guessAfter(f.laughers) }));
    const awards = [];
    const award = (key, title, clue, unit, min) => {
      const r = R[key].filter((x) => x.n > 0);
      if (!r.length || r[0].n < (min || 1)) return;
      awards.push({ type: 'card', award: title, clue, name: r[0].name, stats: [[unit, fmt(r[0].n)]], roast: r.length > 1 ? (two ? T.vs(r[1].name, fmt(r[1].n)) : T.then + ' ' + r.slice(1, 4).map((x) => x.name + ' (' + fmt(x.n) + ')').join(', ') + '.') : '' });
    };
    award('laughsCaused', T.funny, T.funnySub, T.uLaughs, 5);
    award('night', T.night, T.nightSub, T.msgs, 5);
    award('stickers', T.sticker, T.stickerSub, 'stickers', 20);
    award('starters', T.starter, T.starterSub, T.times, 3);
    award('killers', T.killer, T.killerSub, T.times, 3);
    award('links', T.links, s.domains.slice(0, 3).map((d) => d.d).join(' · '), 'links', 10);
    award('laughs', T.laugh, T.laughSub, T.times, 5);
    award('deleted', T.deleted, T.deletedSub, T.msgs, 4);
    award('swears', T.swears, T.swearsSub, T.times, 10);
    award('mentioned', T.mentioned, T.mentionedSub, T.times, 10);
    if (!two) award('ghost', T.ghost, T.ghostSub, T.days, 14);
    awards.forEach((aw, k) => { S.push(aw); if (k % 3 === 2 && g.length) S.push(g.shift()); });
    if (s.duos[0] && !two) S.push({ type: 'duo', kicker: T.duo, a: s.duos[0].a, b: s.duos[0].b, sub: T.duoSub(fmt(s.duos[0].n)) });
    const mono = R.monologue[0];
    if (mono && mono.n >= 8) S.push({ type: 'stat', kicker: T.mono, value: mono.n, unit: mono.name, sub: T.monoSub(mono.n) });
    S.push({ type: 'words', kicker: T.words, items: s.words.slice(0, 24).map((w) => ({ w: w.w, n: w.n })) });
    if (s.catchphrases.length > 5) S.push({ type: 'words', kicker: T.phrases, items: s.catchphrases.slice(0, 14).map((c) => ({ w: c.w, n: c.n })) });
    if (s.renames.length > 1) S.push({ type: 'timeline', kicker: T.renames, items: s.renames.slice(-9).map((r) => ({ date: tstr(r.t).split(',')[0], name: r.name, note: r.who })) });
    if (s.longestMsg && s.longestMsg.len > 400) S.push({ type: 'stat', kicker: T.longK, value: s.longestMsg.len, unit: s.longestMsg.who, sub: T.longSub(fmt(s.longestMsg.len)) });
    S.push({ type: 'stat', kicker: T.streak, value: s.streak.n, unit: T.streakU });
    if (s.silence.s > 12 * 3600) S.push({ type: 'stat', kicker: T.silenceK, value: Math.round(s.silence.s / 3600), unit: T.silenceU, sub: T.silenceSub(s.silence.killer, s.silence.breaker) });
    S.push({ type: 'summary', title: (title || 'WhatsApp') + ' ' + y, lines: [[T.msgs, fmt(s.totals.messages)], [T.day, dstr(s.busiest.date)], [T.funny, R.laughsCaused[0].name], [T.night, R.night[0].name]], top: R.messages.slice(0, 5).map((x) => x.name), ...(two ? { topLabel: T.sumTop } : {}), footer: T.end + ' ' + (y + 1) });
    return { meta: { title: title || 'WhatsApp Wrapped', year: y, lang: lang || 'es' }, slides: S };
  }
  function awardFor(nme, s, T) {
    const R = s.ranks;
    const order = [['laughsCaused', T.funny], ['night', T.night], ['stickers', T.sticker], ['links', T.links], ['starters', T.starter], ['killers', T.killer], ['deleted', T.deleted], ['swears', T.swears], ['laughs', T.laugh], ['mentioned', T.mentioned], ['messages', T.who]];
    for (const [k, label] of order) if (R[k][0] && R[k][0].name === nme) return label;
    for (const [k, label] of order) if (R[k][1] && R[k][1].name === nme) return label + ' #2';
    return T.ghost;
  }

  // ---------------------------------------------------------------- what kind of chat it is (engine/types.md)
  // Code's guess, shown already marked on the one tap «¿Qué chat es?»; the person's tap wins. Two people: «pareja» when love
  // words are frequent, else «mejores amigos». A group: «familia» or «trabajo o estudio» when their words are frequent, else
  // «amigos». The share is of the year's text messages with at least one word of the list. Words friends also use as slang
  // are not on the lists (tío, papi, dad, mom, «reunión»). Measured 5 Dec on Falta uno 2026, a real friends' group: family 0.5%,
  // work 0.4%, love 0.1%; on the invented couple 26.7% love.
  const KINDS = { two: ['pareja', 'mejores amigos'], group: ['amigos', 'familia', 'trabajo o estudio'] };
  const words_ = (ws) => new RegExp('(^|[^\\p{L}])(?:' + ws.join('|') + ')(?=$|[^\\p{L}])', 'u');
  const LOVE_W = words_(['te amo', 'te quiero', 'te extrano', 'mi amor', 'amor', 'amorcito', 'bebe', 'bb', 'mi vida', 'carino', 'corazon', 'besos?',
    'love you', 'miss you', 'babe', 'baby', 'honey', 'my love']);
  const FAMILY_W = words_(['mama', 'mami', 'mamita', 'papa', 'hij[oa]s?', 'hijit[oa]s?', 'abuel[oa]s?', 'abuelit[oa]s?', 'abue', 'niet[oa]s?',
    'prim[oa]s?', 'sobrin[oa]s?', 'familia', 'bendicion(?:es)?', 'bendiga', 'grandma', 'grandpa', 'family']);
  const WORK_W = words_(['meeting', 'clientes?', 'proyecto', 'entregables?', 'informe', 'reporte', 'deadline', 'oficina', 'zoom', 'jefe', 'gerente',
    'presentacion', 'cronograma', 'propuesta', 'profe', 'profesor(?:a|es)?', 'clases?', 'examen(?:es)?', 'parcial', 'tareas?', 'curso',
    'exposicion', 'practica', 'universidad', 'colegio', 'silabo', 'sustentacion', 'client', 'project', 'office', 'boss', 'class', 'exam',
    'homework', 'assignment', 'teacher', 'professor', 'lecture']);
  const KIND_AT = { love: 0.05, family: 0.03, work: 0.03 };
  function guessKind(all, stats) {
    const tz = (stats.meta.tzHours || 0) * 3600, who = new Set(stats.meta.people);
    const texts = all.filter((m) => m.kind === 'text' && who.has(m.who) && new Date((m.t + tz) * 1000).getUTCFullYear() === stats.meta.year).map((m) => plainLow(m.text));
    const share = (re) => (texts.length ? Math.round(texts.filter((t) => re.test(t)).length / texts.length * 1000) / 1000 : 0);
    const love = share(LOVE_W), family = share(FAMILY_W), work = share(WORK_W), two = !!stats.pair;
    let kind = 'amigos';
    if (two) kind = love >= KIND_AT.love ? 'pareja' : 'mejores amigos';
    else if (family >= KIND_AT.family && family >= 1.5 * work) kind = 'familia';
    else if (work >= KIND_AT.work && work >= 1.5 * family) kind = 'trabajo o estudio';
    return { kind, options: two ? KINDS.two : KINDS.group, love, family, work };
  }

  // ---------------------------------------------------------------- what can be sold: the ONE source for the page's offer and the maker
  // sale(all, opts) decides the year a Wrapped is about, its message count and whether it can be sold. The page (site/next take())
  // and the maker (engine/cli.js stats -> stats.sale -> engine/make.py count()) both ask this function and nothing else.
  // The year: the LATEST year with at least PAID_MIN messages (the best Wrapped the buyer can get: a full year of theirs, the most
  // recent one, never a nearly empty January or a year that is only system lines); when no year has that many, the year with the
  // most messages (latest on a tie), shown for free and not sold. A message is counted as computeStats counts it (not a system
  // line, not Meta AI, in the year at opts.tzHours), so `messages` is that year's stats.totals.messages.
  // -> {year: n | null, messages: n, people: n, ok: bool, why: null | 'empty' | 'short' | 'alone', min: PAID_MIN}
  const PAID_MIN = 300;
  function sale(all, opts) {
    opts = opts || {};
    const tz = (opts.tzHours || 0) * 3600, skip = new Set(opts.skip || ['Meta AI', '?']), n = {}, who = {};
    for (const m of all) {
      if (m.kind === 'system' || skip.has(m.who)) continue;
      const y = new Date((m.t + tz) * 1000).getUTCFullYear();
      n[y] = (n[y] || 0) + 1; (who[y] || (who[y] = new Set())).add(m.who);
    }
    const ys = Object.keys(n).map(Number).sort((a, b) => b - a);
    if (!ys.length) return { year: null, messages: 0, people: 0, ok: false, why: 'empty', min: PAID_MIN };
    const full = ys.find((y) => n[y] >= PAID_MIN);
    const year = full !== undefined ? full : ys.reduce((b, y) => (n[y] > n[b] ? y : b), ys[0]);
    const people = who[year].size, why = people < 2 ? 'alone' : n[year] < PAID_MIN ? 'short' : null;
    return { year, messages: n[year], people, ok: !why, why, min: PAID_MIN };
  }

  // ---------------------------------------------------------------- the free preview (engine/types.md › «The line between free and paid»)
  // Code only, no model; none of it reaches the paid prompt. A very small cool preview, then what is theirs and locked.
  const FREE_MIN = 50;  // a person with fewer messages in the year is never accused by name
  // the paid recipe asks «one card per active person (the top 10 to 15 people by messages)»: 10 is what it gives for sure, and
  // engine/answer_locked.js adds by code the card of any of them the story lacks
  const PRIZE_MIN = 20, PRIZE_MAX = 10;
  // the front page's «left out» list, by stems (a word that STARTS with one of these, accents and case set aside): partners and
  // sex, work gossip, slurs (origin, race, body, sexuality), drugs and drinking, money and payments, health and the body, deaths.
  // A message that holds a digit or a currency sign never gives a free phrase either (an amount, a price, a phone number).
  const LEFT_OUT = new RegExp('(^|[^\\p{L}])(?:' + [
    // partners, sex
    'novi', 'enamorad', 'espos', 'crush', 'jerma', 'flac', 'pareja', 'amante', 'mi gord', 'mi flac', 'hembr', 'chibol', 'sexo', 'cach[ae]',
    'tir[ae]r', 'pack', 'nudes?', 'culea', 'chap[ae]', 'calat', 'jat[ae]', 'tramp', 'cuern', 'saliente',
    // work gossip
    'jef[ea]', 'chamba', 'trabajo', 'oficina', 'gerente', 'sueldo', 'renunci', 'despid', 'botaron', 'me bot', 'contrato',
    // slurs and insults about origin, race, body, sexuality
    'chol[oa]', 'cholit', 'serran', 'indi[oa]', 'negr[oa]', 'negrit', 'zamb', 'chin[oa]', 'chinit', 'maric', 'cabr[oa]', 'rosquet', 'lesbi', 'trol[oa]',
    'trav[ae]', 'mongol', 'retrasad', 'subnormal', 'enan[oa]', 'coj[oa]', 'gord', 'panz',
    // drugs and drinking
    'weed', 'hierba', 'porro', 'marihuana', 'droga', 'tronch', 'bareto', 'extasis', 'perico', 'pastill', 'chela', 'trago', 'borrach', 'ebri',
    'resaca', 'pisco', 'vodka', 'cervez', 'chup[ae]',
    // money and payments
    'dolar', 'dinero', 'billete', 'yap[ae]', 'plin', 'transf', 'deposit', 'pag[aoeu]', 'cobr', 'deb[eo]', 'deud', 'prest', 'cuota', 'quincena',
    'banco', 'tarjeta', 'factura', 'vuelto', 'efectivo', 'venmo', 'interes',
    // health and the body
    'enferm', 'hospital', 'clinic', 'medic', 'doctor', 'fiebre', 'dolor', 'duel[ea]', 'gripe', 'covid', 'cancer', 'depre', 'ansie', 'terapia',
    'psicolog', 'psiquiatr', 'cirug', 'operac', 'embaraz', 'vomit', 'diarrea', 'dieta', 'kilos', 'emergencia', 'sangr', 'herid',
    // deaths
    'muri', 'muert', 'falle', 'velorio', 'entierro', 'luto', 'funeral', 'cementerio', 'difunt', 'pesame',
  ].join('|') + ')', 'u');
  // ... and these only as whole words (as stems they would take «exacto», «ronda», «documento», «carola»)
  const LEFT_OUT_W = words_(['ex', 'md', 'lsd', 'doc', 'rip', 'ron', 'pay', 'feo', 'fea', 'gay', 'coca', 'caro', 'barato', 'peso', 'regla', 'tomar', 'tomamos', 'cash', 'money', 'soles?', 'lucas?', 'mangos?', 'plata', 'opera', 'tiros?', 'un tiro', 'jala', 'jalar', 'culo', 'pene', 'pinga', 'verga', 'tetas?', 'gorda', 'mi chic[oa]', 'sexy', 'fum', 'fumar', 'fumamos', 'precio', 'cuesta']);
  const leftOut = (low) => LEFT_OUT.test(low) || LEFT_OUT_W.test(low);
  const MONEY_SIGN = /[\d$€£]|s\/\.?/i;
  // common first names and short forms (Peru, Latin America, Spain): a third party even when typed in lowercase («y la pati»)
  const FIRST_NAMES = new Set(('ana anita andrea angela angie carla carlos carmen caro carolina cami camila cata catalina chio clau claudia cris cristina daniel dani '
    + 'daniela david diana diego edu eduardo elena eli elisa ema emilia esteban fabi fabiola fer fernanda fernando flor gabi gabriela gaby gonzalo guille '
    + 'gustavo ivan javi javier jesus jime jimena joaquin jorge jose josefina juan juana juancho juanca juanpa julia julio karen kari karina laura lau leo '
    + 'lucia lucho luis luisa lupe majo manu manuel mari maria mariana mario marta martin mateo meche mechi memo mili miguel moni monica nacho naty nati natalia '
    + 'nico nicolas pablo paco pancho paola pati paty patricia paula pedro pepe pili pilar rafa rafael raul ricardo rocio rodrigo rosa rosi sara sebas sebastian '
    + 'sergio silvia sofi sofia susana tere teresa tito tomas toño valeria vale vero veronica vicky victor ximena xime yoli lolo chema charo kike kiko beto alberto '
    + 'alejandro ale alex alonso andres adri adriana bruno cesar checo chris coco dario elvis enrique frank gian gianella giuliana hugo jaime jhon kevin lalo lucas '
    + 'luciana marco marcos mauri mauricio max melissa mia nancy oscar renzo roberto rosario ruben samuel santi santiago sandra tati tatiana ursula walter willy').split(' '));
  const TITLE_W = /(^|[^\p{L}])(?:sr|sra|srta|senor|senora|don|dona|tio|tia|profe|abuel[oa]|primo|prima|suegr[oa]|cunad[oa])(?=$|[^\p{L}])/u;
  const PET_W = words_(['amor', 'amorcito', 'bebe', 'bb', 'gord[oa]', 'gordit[oa]', 'gordi', 'mi vida', 'carino', 'corazon', 'chiqui', 'osit[oa]',
    'princesa', 'babe', 'baby', 'honey']);
  const LOVE_PHRASES = ['te amo', 'te quiero', 'te extraño', 'mi amor', 'i love you', 'love you', 'miss you'];
  // A quoted phrase reaches a free card (with its name, or with the name hidden as a guess) only when EVERY word of it is on this
  // list of harmless everyday chat words (Spanish as written in Peru and Latin America, and English; accents set aside). Words
  // about money, debts, payments, health, the body, sex, partners and family roles, drugs and drink, death, religion, politics,
  // work, insults, origin and race, and every name or nickname are simply not here: slang, rare words and names are refused
  // without anyone having to list them. The «left out» list above stays as a second lock on top.
  const FREE_WORDS = new Set((
    // greetings, goodbyes, thanks, yes and no
    'hola holi holis oe oye ey hey hi hello helo bye chau chao adios buenas buenos buen buena dia dias tarde tardes noche noches saludos '
    + 'gracias graciass thanks thank thx porfa porfis favor please pls perdon sorry disculpa disculpen '
    + 'si sip sipi sii yes yeah yep yup no nop nope nel ok oki okey okay okis doki dale listo lista listos listas sale va vale claro obvio '
    + 'bueno ya yaa simon sure fine cool nice great good alright right '
    // fillers, reactions, chat slang that is harmless
    + 'pe pues pue po nomas noma nomás causa broder bro brother pata patas compa compas amigo amigos amiga amigas gente chicos chicas muchachos '
    + 'team guys everyone all bacan bacano chevere chido genial excelente perfecto perfecta super tranqui tranquilo tranquila normal fresh '
    + 'pucha chuta caramba asu uy uyy uff wow guau ah ahh oh ohh eh ehh mmm mm hmm aja ajá orale andale che neta onda pina roche toque '
    + 'brutal tremendo increible mostro guay mola epico omg yaps habla hablen hablamos hablando manyas cachaste entiendo entendi entendido '
    + 'verdad serio enserio cierto exacto exactamente igual tal cual capaz quizas talvez tal vez puede ser seguro segurisimo jaa '
    // laughter and short forms a Peruvian chat types (the owner's look, 5 Dec): none names a person, money, health or a body
    + 'jaja jajaja jajajaja jajajajaja jeje jejeje jiji ja je haha hahaha lol xd creo crees idea buenazo bravazo manya wey pana parce '
    + 'toy tas ta ps pes nah sep obvi xfa tmb tb nv '
    // pronouns, articles, prepositions, joiners
    + 'yo tu tú vos el ella ellos ellas nosotros nosotras ustedes usted me te le nos les lo la los las un una unos unas de del a al en con sin '
    + 'por para y o u e ni pero porque xq pq q k que qué mas más menos tan tanto tanta solo sola solos tambien tampoco todavia aun aún '
    + 'mi mis tus su sus este esta esto estos estas ese esa eso esos esas aquel otro otra otros otras algo alguien nadie cada cual cuales '
    + 'cuando donde adonde quien quienes como todo toda todos todas nada muy mucho mucha muchos muchas poco poca pocos ahi ahí asi así '
    + 'the an to at in on of for with and or but not my your our we us you they it its this that these those me i im is are was be been '
    + 'am do does did dont cant wont lets let so too very really just still again also here there what who where when why how which '
    // time
    + 'hoy ayer manana mañana ahora ahorita luego despues después antes rato ratito ratos momento momentito minuto minutos segundo segundos '
    + 'hora horas temprano siempre nunca vez veces semana semanas finde fin mes meses sabado domingo lunes martes miercoles jueves viernes '
    + 'today tomorrow tonight yesterday now later soon early late morning evening weekend week minute minutes hour hours time ready almost '
    // places
    + 'casa calle centro parque playa cine plaza esquina puerta abajo arriba cerca lejos camino aca acá aqui aquí alla allá alli afuera adentro '
    + 'lado sitio lugar cancha estadio home house street park beach place way '
    // coming, going, seeing, arriving, waiting, being, doing
    + 'voy vas vamos van ir ire iremos fui fuimos fue fueron vengo vienes viene venimos vienen ven vente venir llego llegas llega llegamos '
    + 'llegan llegue llegué llegaste llego llegó llegaron llegando salgo sales salimos salen saliendo salir sali salió salio veo ves ve vemos '
    + 'vi viste vio vimos vieron ver viendo mira miren mirando espera esperen espero esperando esperame espérame aguanta aguanten '
    + 'estoy estas estás esta está estamos estan están estaba estabas estuve estuvo soy eres es somos son era eramos hay habia había '
    + 'tengo tienes tiene tenemos tienen hago haces hace hacemos hacen hacer hice hizo hicimos haciendo puedo puedes puede podemos pueden '
    + 'digo dices dice decimos dicen dijo dije decir sabes sabe sabia sabemos avisa avisen aviso avisame avísame avisas confirma confirmo '
    + 'confirmen llamo llama llamas llamen escribe escribo escriban contesta contesten respondan responde paso pasa pasas pasamos pasen '
    + 'pasando vuelvo vuelve volvemos regreso regresa empieza empezamos empezar termina terminamos acabo acabe ando anda andamos '
    + 'pongo pones pone ponemos traigo trae traemos llevo lleva bajo baja bajen subo sube suban entro entra entren abre abro abran '
    + 'cierro cierra quedamos queda quedo nos vemos vemos juego juega jugamos jugar partido pichanga pelota futbol fulbito '
    + 'comemos comer comamos almorzamos almorzar cenamos cenar desayunar duermo dormir desperte desperté levanto '
    + 'recien recién apurate apúrate apurense corre corran avanza avancen sigue seguimos falta faltan '
    + 'go going gone come coming came see seen saw look looking watch wait waiting get got leave leaving arrive arrived here '
    + 'done doing make made play playing eat eating sleep sleeping call text tell told know think said say says '
    // things of a chat and of a day out
    + 'foto fotos video videos link links audio audios sticker stickers mensaje mensajes chat grupo cel celular wsp whatsapp llamada '
    + 'comida almuerzo cena desayuno cafe café pizza pollo parrilla hamburguesa ceviche pan postre helado menu chifa '
    + 'food lunch dinner breakfast coffee game match photo photos message group phone '
    // a few plain adjectives
    + 'rapido rápido lento grande chiquito nuevo nueva lindo linda bonito bonita facil fácil dificil difícil raro rara mejor peor primero '
    + 'ultimo último listo pronto tarde temprano full new big small fast slow first last best').split(/\s+/).filter(Boolean)
    .map((w) => w.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()));
  // The ONE exception, for a chat of two only: their own «te amo» may be counted for the pair («¿Quién lo dice más?»): it is their
  // own chat and it is the product's selling card. Whole phrases, never words: «te» + anything else is still word by word.
  const PAIR_LOVE_OK = new Set(['te amo', 'te quiero', 'te extrano', 'te adoro', 'te amo mucho', 'te quiero mucho', 'te extrano mucho',
    'i love you', 'love you', 'love u', 'i love u', 'i miss you', 'miss you']);
  const freeWords = (key, two) => { // -> true when a phrase may be quoted on a free card
    const k = plainLow(key).replace(/\s+/g, ' ').trim();
    if (two && PAIR_LOVE_OK.has(k)) return true;
    return k.split(' ').every((w) => FREE_WORDS.has(w) || FREE_WORDS.has(w.replace(/([aeiou])\1+$/, '$1')));   // «holaa» is «hola»; never a consonant («miss» is not «mis»)
  };
  function yearTexts(all, stats) { // name -> that person's text messages of the year
    const tz = (stats.meta.tzHours || 0) * 3600, out = {};
    for (const nm of stats.meta.people) out[nm] = [];
    for (const m of all) if (m.kind === 'text' && out[m.who] && new Date((m.t + tz) * 1000).getUTCFullYear() === stats.meta.year) out[m.who].push(m.text);
    return out;
  }
  // a name: a word the chat itself writes with a capital in the middle of a sentence (not first, not after . ! ?), at least
  // twice, or nearly always anywhere; and every common first name. Not a member's: a third party, in ANY case afterwards.
  function properNames(texts, members) {
    const cap = {}, capAny = {}, any = {};
    for (const t of texts) t.split(/\s+/).forEach((w, i, ws) => {
      const k = plainLow(w.replace(/[^\p{L}]/gu, '')), up = /^\p{Lu}\p{Ll}/u.test(w);
      if (k.length < 3 || STOP.has(k)) return;
      inc(any, k); if (up) inc(capAny, k);
      if (i && up && !/[.!?¡¿…:]$/.test(ws[i - 1])) inc(cap, k);
    });
    const out = new Set([...FIRST_NAMES].filter((k) => !members.has(k)));
    for (const k in any) if (!members.has(k) && ((cap[k] || 0) >= 2 || (any[k] >= 3 && (capAny[k] || 0) / any[k] >= 0.9))) out.add(k);
    return out;
  }

  // A group: the ONE number that accuses one name, and up to two more of the same kind whose name the page hides
  // («Alguien dijo "ya voy" 112 veces · ¿quién?»). Each: {name, phrase, n} = a short message this person sends again and
  // again, n = times they typed it (countSaid, the paid check's own count), at least half of everyone's (twice a fair share in a group of 5+). Ranked by punch for
  // this chat: n times that share. Never a person under FREE_MIN messages, never a phrase of the «left out» list, a laugh,
  // only stop words, a digit, or a name that is not a member's. -> {shown: {...} | null, hidden: [{...}, ...]}
  function freeAccuse(all, stats) {
    const texts = yearTexts(all, stats), names = stats.meta.people, two = !!stats.pair;
    const everyone = [].concat(...names.map((nm) => texts[nm]));
    const members = new Set(names.map((nm) => plainLow(nm.split(/[\s(]/)[0])));
    const proper = properNames(everyone, members);
    const best = [];
    for (const nm of names) {
      if (stats.people[nm].n < FREE_MIN) continue;
      const keys = {};
      for (const t of texts[nm]) {
        const ws = t.match(WORD) || [];
        if (!ws.length || ws.length > 4 || t.length > 32 || MONEY_SIGN.test(t)) continue;   // an amount or a price is never a free phrase
        const key = squash(t).replace(/[^a-záéíóúüñ ]/g, ' ').replace(/\s+/g, ' ').trim();
        if (key.length >= 4) inc(keys, key);
      }
      let top = null;
      for (const key in keys) {
        if (keys[key] < 5 || /\d/.test(key) || LAUGH.test(key) || !freeWords(key, two) || leftOut(plainLow(key)) || TITLE_W.test(plainLow(key)) || (key.match(SWEAR) || []).length) continue;
        const ws = key.split(' ');
        if ((ws.length === 1 && STOP.has(ws[0])) || ws.every((w) => members.has(plainLow(w))) || ws.some((w) => proper.has(plainLow(w)))) continue;   // one stop word, or only names: no accusation
        const n = countSaid(texts[nm], key), tot = countSaid(everyone, key);
        if (n < 5 || n / tot < Math.min(0.5, 2 / names.length)) continue;   // half of everyone's, or twice a fair share in a big group
        const punch = n * n / tot;
        if (!top || punch > top.punch) top = { name: nm, phrase: key, n, punch };
      }
      if (top) best.push(top);
    }
    best.sort((a, b) => b.punch - a.punch);
    const out = [], seen = new Set();
    for (const b of best) if (!seen.has(b.phrase) && out.length < 3) { seen.add(b.phrase); out.push({ name: b.name, phrase: b.phrase, n: b.n }); }
    return { shown: out[0] || null, hidden: out.slice(1) };
  }

  // Two people: messages each and who writes first each day, for free; for each locked card only whether this chat can
  // fill it, so a locked card never promises what the paid one cannot hold. -> {messages: {A: n, B: m}, first: {A, B},
  // locked: {love: bool (a love phrase typed 10+ times between them), slower: bool (30+ replies each, two different
  // medians), petNames: bool (20+ messages with a pet name)}}
  function freePair(all, stats) {
    if (!stats.pair) return null;
    const names = stats.meta.people, texts = yearTexts(all, stats), P = stats.pair;
    const sum = (p) => names.reduce((a, nm) => a + countSaid(texts[nm], p), 0);
    return {
      messages: Object.fromEntries(names.map((nm) => [nm, stats.people[nm].n])),
      first: Object.fromEntries(names.map((nm) => [nm, P.dayFirst[nm]])),
      locked: {
        love: LOVE_PHRASES.some((p) => sum(p) >= 10),
        slower: names.every((nm) => P.replies[nm] >= 30 && P.replyMin[nm] !== null) && P.replyMin[names[0]] !== P.replyMin[names[1]],
        petNames: petNames(all, stats).length > 0,
      },
    };
  }

  // What is inside their paid Wrapped that code knows before paying: who gets a locked prize card, and the offer's counts.
  // -> {prized: [names], prizes: n, people: n, messages: n (all the year's messages, counted by code; the writer reads a
  // digest of them, not each one)}
  function freeOffer(stats) {
    const names = stats.meta.people, two = !!stats.pair;
    const prized = two ? names.slice() : names.filter((nm) => stats.people[nm].n >= PRIZE_MIN).slice(0, PRIZE_MAX);
    return { prized, prizes: two ? PAIR_CARDS * 2 : prized.length, each: two ? PAIR_CARDS : 1, people: names.length, messages: stats.totals.messages };
  }

  // accuseByHabit(stats, not): a number that accuses one name by a habit code counts (night messages, stickers, audios, deleted
  // messages), for a chat where freeAccuse finds no phrase. The same bars as freeAccuse: never a person under 50 messages, and
  // the person holds at least half of everyone's (twice a fair share in a group of 5+). The page's own copy (site/next
  // accuseByHabit) gives the same answer. -> {name, habit, n} | null
  function accuseByHabit(stats, not) {
    const all = stats.meta.people;
    let best = null;
    for (const [habit, min] of [['night', 30], ['stickers', 40], ['audios', 30], ['deleted', 10]]) {
      const tot = all.reduce((a, nm) => a + stats.people[nm][habit], 0);
      for (const nm of all) {
        const n = stats.people[nm][habit], share = n / tot;
        if (nm !== not && stats.people[nm].n >= FREE_MIN && n >= min && share >= Math.min(0.5, 2 / all.length) && (!best || share > best.share)) best = { name: nm, habit, n, share };
      }
    }
    return best && { name: best.name, habit: best.habit, n: best.n };
  }

  // The pet names of a chat of two: ONE function and ONE threshold for the free tease («Sus apodos · ¿cuáles?»), freePair's flag and the
  // paid answer (lockedAnswers' «words» screen holds exactly this list). Nothing under PET_MIN messages with a pet word between them.
  // -> [{w, n}] (up to 5, the most typed first) | [] (a group, or too few)
  const PET_MIN = 20;
  function petNames(all, stats) {
    if (!stats.pair) return [];
    const texts = yearTexts(all, stats), pets = {};
    let msgs = 0;
    for (const nm of stats.meta.people) for (const t of texts[nm]) {
      const low = plainLow(t);
      if (!PET_W.test(low)) continue;
      msgs++;
      for (const w of low.split(/[^\p{L}]+/u)) if (w && PET_W.test(w)) pets[w] = (pets[w] || 0) + 1;
    }
    return msgs < PET_MIN ? [] : Object.entries(pets).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([w, n]) => ({ w, n }));
  }

  // The prize cards code builds for one person of a chat of two (freeOffer promises PAIR_CARDS each: «3 para cada uno»), from its own
  // counts only, never the model's: first each measure this person leads (the paid recipe's awards), then three that every writer
  // has (messages, days they wrote, their busiest month). -> [card slides], at least 3 for anyone with a message in the year
  const PAIR_CARDS = 3;
  function pairCards(nm, s, lang) {
    const base = L[lang] || L.es, T = Object.assign({}, base, base.two), en = lang === 'en', P = s.people[nm], R = s.ranks;
    const fmt = (n) => Math.round(n).toLocaleString(en ? 'en-US' : 'es-PE');
    const other = s.meta.people.find((x) => x !== nm);
    const out = [];
    for (const [k, title, unit, min] of [['laughsCaused', T.funny, T.uLaughs, 5], ['night', T.night, T.msgs, 5], ['stickers', T.sticker, 'stickers', 20],
      ['starters', T.starter, T.times, 3], ['killers', T.killer, T.times, 3], ['links', T.links, 'links', 10], ['laughs', T.laugh, T.times, 5],
      ['deleted', T.deleted, T.msgs, 4], ['swears', T.swears, T.times, 10], ['mentioned', T.mentioned, T.times, 10]]) {
      const r = (R[k] || []).filter((x) => x.n > 0);
      if (r[0] && r[0].name === nm && r[0].n >= min && !(r[1] && r[1].n === r[0].n))
        out.push({ type: 'card', award: title, name: nm, stats: [[unit, fmt(r[0].n)]], roast: r[1] ? T.vs(r[1].name, fmt(r[1].n)) : '' });
    }
    const month = P.monthly.indexOf(Math.max(...P.monthly));
    out.push({ type: 'card', award: en ? 'Messages' : 'Mensajes', name: nm, stats: [[T.msgs, fmt(P.n)]], roast: T.vs(other, fmt(s.people[other].n)) });
    out.push({ type: 'card', award: en ? 'Days they wrote' : 'Días que escribió', name: nm, stats: [[T.days, fmt(P.activeDays)]] });
    out.push({ type: 'card', award: en ? 'Their month' : 'Su mes', name: nm, stats: [[T.monthsLong[month], fmt(P.monthly[month])]] });
    return out;
  }

  // Everything the free part may show with the name hidden («"ya voy" · 112 veces · ¿quién?», «min en responder · ¿quién?»,
  // «Sus apodos · ¿cuáles?»), whatever kind was tapped: the paid Wrapped answers all of it (lockedAnswers). Code only, the
  // same functions the page calls on the same chat. -> {phrases: [{name, phrase, n}], habit: {name, habit, n} | null,
  // slower: {name, n} | null, pets: [{w, n}]}
  function freeLocked(all, stats) {
    const acc = freeAccuse(all, stats), two = freePair(all, stats);
    if (!two) {
      const shown = acc.shown || accuseByHabit(stats);
      const h = accuseByHabit(stats, shown && shown.name);
      return { phrases: acc.hidden.slice(0, 2), habit: h && h.habit !== (shown || {}).habit ? h : null, slower: null, pets: [] };
    }
    const names = stats.meta.people, P = stats.pair;
    const slowest = names.slice().sort((x, y) => (P.replyMin[y] || 0) - (P.replyMin[x] || 0))[0];
    return { phrases: [acc.shown].concat(acc.hidden).filter(Boolean),   // a chat of two may tease any of them, by the kind tapped
      habit: null, slower: two.locked.slower ? { name: slowest, n: P.replyMin[slowest] } : null, pets: petNames(all, stats) };
  }

  // The paid Wrapped's answer to the locked cards, built by code in the player's own screen types: one ranking with who said
  // each teased phrase (and the habit, and who answers slower), and the pet names as words. -> [slides] (empty when nothing
  // was teased)
  function lockedAnswers(all, stats, lang) {
    const T = L[lang] || L.es, en = lang === 'en', f = freeLocked(all, stats), items = [];
    const habitU = en ? { night: 'late-night messages', stickers: 'stickers', audios: 'voice notes', deleted: 'deleted messages' }
      : { night: 'mensajes de madrugada', stickers: 'stickers', audios: 'audios', deleted: 'mensajes eliminados' };
    for (const x of f.phrases) items.push({ name: x.name, value: x.n, unit: T.times, note: '«' + x.phrase + '»' });
    if (f.habit) items.push({ name: f.habit.name, value: f.habit.n, unit: habitU[f.habit.habit] });
    if (f.slower) items.push({ name: f.slower.name, value: f.slower.n, unit: 'min', note: en ? 'to answer' : 'en responder' });
    const out = [];
    if (items.length) out.push({ type: 'rank', kicker: en ? 'What we kept locked' : 'Lo que estaba bloqueado', title: en ? 'Now with names' : 'Ahora sí, con nombre',
      items: items.slice(0, 5), locked: true });
    if (f.pets.length) out.push({ type: 'words', kicker: en ? 'Your pet names' : 'Sus apodos', items: f.pets, locked: true });
    return out;
  }

  return { parseExport, computeStats, sale, PAID_MIN, digest, autoStory, strings: L, countSaid, guessKind, KINDS, freeAccuse, freePair, freeOffer, accuseByHabit, freeLocked, lockedAnswers, petNames, pairCards, PAIR_CARDS, awardFor, PRIZE_MAX };
});
