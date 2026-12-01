/**
 * Manglish: Malayalam written in the plain English letters people type on their phones
 * ("aadiyil vachanam undaayirunnu"), for readers who speak Malayalam but do not read its
 * script. Long vowels are doubled (aa, ee, oo); ട inside a word is "d" (idayan), ത്ത and
 * ച്ച are "th" and "ch" (lokathe, snehichu); a word ending in ് is said with a short "u"
 * (athukondu). Sentences start with a capital letter.
 *
 * The text is only drawn differently: everything the app keeps about a verse (the word
 * links, highlights, notes, the words of Jesus) stays in the offsets of the Malayalam
 * text, and `at` maps each of them to its place in the Manglish.
 *
 * Plain TypeScript with nothing to compile away but types, so the database build
 * (scripts/build-db.mjs) can import it as it is.
 */

const VOWELS: Record<string, string> = {
  'അ': 'a', 'ആ': 'aa', 'ഇ': 'i', 'ഈ': 'ee', 'ഉ': 'u', 'ഊ': 'oo', 'ഋ': 'ri', 'എ': 'e', 'ഏ': 'e', 'ഐ': 'ai', 'ഒ': 'o', 'ഓ': 'o', 'ഔ': 'au',
};
const SIGNS: Record<string, string> = {
  'ാ': 'aa', 'ി': 'i', 'ീ': 'ee', 'ു': 'u', 'ൂ': 'oo', 'ൃ': 'ri', 'െ': 'e', 'േ': 'e', 'ൈ': 'ai', 'ൊ': 'o', 'ോ': 'o', 'ൌ': 'au', 'ൗ': 'au',
};
const CONSONANTS: Record<string, string> = {
  'ക': 'k', 'ഖ': 'kh', 'ഗ': 'g', 'ഘ': 'gh', 'ങ': 'ng', 'ച': 'ch', 'ഛ': 'chh', 'ജ': 'j', 'ഝ': 'jh', 'ഞ': 'nj', 'ട': 't', 'ഠ': 'th',
  'ഡ': 'd', 'ഢ': 'dh', 'ണ': 'n', 'ത': 'th', 'ഥ': 'th', 'ദ': 'd', 'ധ': 'dh', 'ന': 'n', 'പ': 'p', 'ഫ': 'ph', 'ബ': 'b', 'ഭ': 'bh',
  'മ': 'm', 'യ': 'y', 'ര': 'r', 'ല': 'l', 'വ': 'v', 'ശ': 'sh', 'ഷ': 'sh', 'സ': 's', 'ഹ': 'h', 'ള': 'l', 'ഴ': 'zh', 'റ': 'r', 'ഺ': 't',
};
const CHILLU: Record<string, string> = { 'ൻ': 'n', 'ർ': 'r', 'ൽ': 'l', 'ൾ': 'l', 'ൺ': 'n', 'ൿ': 'k', 'ൔ': 'm', 'ൕ': 'y', 'ൖ': 'zh' };
// Two consonants joined by ്, as they are usually spelled.
const CLUSTERS: Record<string, string> = {
  'ന്ന': 'nn', 'ക്ക': 'kk', 'ട്ട': 'tt', 'റ്റ': 'tt', 'ത്ത': 'th', 'പ്പ': 'pp', 'മ്മ': 'mm', 'ല്ല': 'll', 'ള്ള': 'll', 'ച്ച': 'ch',
  'ജ്ജ': 'jj', 'ണ്ണ': 'nn', 'യ്യ': 'yy', 'വ്വ': 'vv', 'ശ്ശ': 'shsh', 'സ്സ': 'ss', 'ഞ്ഞ': 'nj', 'ങ്ങ': 'ng', 'ങ്ക': 'nk',
  'ഞ്ച': 'nch', 'ണ്ട': 'nd', 'ന്ത': 'nth', 'ന്ദ': 'nd', 'ന്റ': 'nt', 'മ്പ': 'mp', 'ന്ധ': 'ndh', 'ക്ഷ': 'ksh', 'ഗ്ഗ': 'gg',
  'ദ്ദ': 'dd', 'ബ്ബ': 'bb', 'ത്ഥ': 'th',
};
const CHILLU_BASE: Record<string, string> = { 'ൻ': 'ന', 'ർ': 'ര', 'ൽ': 'ല', 'ൾ': 'ള', 'ൺ': 'ണ', 'ൿ': 'ക' };
const VIRAMA = '\u0d4d';
const ZWJ = '\u200d';
const ZWNJ = '\u200c';
const isMalayalam = (c: string | undefined) => !!c && c >= '\u0d00' && c <= '\u0d7f';

export interface Manglish {
  /** The text in Manglish. */
  text: string;
  /**
   * Where each offset of the Malayalam text falls in `text`: at[i] for the character at i,
   * and at[length] for the end. Letters drawn as one (a consonant with its vowel sign)
   * share the place of the first.
   */
  at: number[];
}

/**
 * The text in Manglish. `sentenceStart`: whether the text starts a sentence and takes a
 * capital (a verse that goes on from the one before does not).
 */
export function toManglish(src: string, sentenceStart = true): Manglish {
  const at: number[] = new Array(src.length + 1);
  let out = '';
  let i = 0;
  const n = src.length;
  // One unit of the Malayalam, src[from, to), drawn as `s`.
  const put = (from: number, to: number, s: string) => {
    for (let k = from; k < to; k++) at[k] = out.length;
    out += s;
  };
  while (i < n) {
    const c = src[i];
    const start = i;
    if (c === ZWJ || c === ZWNJ) {
      put(i, i + 1, '');
      i++;
      continue;
    }
    if (VOWELS[c]) {
      i++;
      put(start, i, VOWELS[c]);
      continue;
    }
    // A chillu with ് before a consonant (ൻ്റ, as the OMCV writes ന്റ) is that consonant joined to it.
    const cons = CONSONANTS[c] ? c : CHILLU_BASE[c] && src[i + 1] === VIRAMA && CONSONANTS[src[i + 2]] ? CHILLU_BASE[c] : null;
    if (CHILLU[c] && !cons) {
      i++;
      put(start, i, CHILLU[c]);
      continue;
    }
    if (c === 'ം') {
      i++;
      put(start, i, 'm');
      continue;
    }
    if (c === 'ഃ') {
      i++;
      put(start, i, 'h');
      continue;
    }
    if (!cons) {
      i++;
      // A vowel sign or ് with no letter before it (a slip in the source): its sound, or nothing.
      put(start, i, SIGNS[c] ?? (c === VIRAMA ? '' : c));
      continue;
    }
    // A consonant, or two joined by ്, then its vowel.
    let base: string;
    const pair = cons + src.slice(i + 1, i + 3);
    if (pair[1] === VIRAMA && CONSONANTS[pair[2]] && CLUSTERS[pair]) {
      base = CLUSTERS[pair];
      i += 3;
    } else if (c === 'ന' && src[i + 1] === VIRAMA && src[i + 2] === ZWJ && src[i + 3] === 'റ') {
      // ന്‍റ, the old way of writing ന്റ that the IRV keeps: "nt".
      base = 'nt';
      i += 4;
    } else {
      base = CONSONANTS[cons];
      // ട inside a word is said "d" (ഇടയൻ, idayan); at the start of one, "t".
      if (c === 'ട' && isMalayalam(src[i - 1]) && src[i - 1] !== VIRAMA) base = 'd';
      i++;
      if (src[i] === VIRAMA && src[i + 1] === ZWJ) {
        // A chillu written as the consonant, ് and a joiner.
        i += 2;
        put(start, i, base);
        continue;
      }
      if (src[i] === VIRAMA && CONSONANTS[src[i + 1]]) {
        // Joined to the next consonant: no vowel of its own.
        i++;
        put(start, i, base);
        continue;
      }
    }
    if (SIGNS[src[i]]) {
      i++;
      put(start, i, base + SIGNS[src[i - 1]]);
    } else if (src[i] === VIRAMA) {
      i++;
      if (src[i] === ZWNJ) i++;
      // At the end of a word ് is said as a short "u" (അതുകൊണ്ട്, athukondu).
      put(start, i, base + (isMalayalam(src[i]) ? '' : 'u'));
    } else if (src[i] === 'ം') {
      i++;
      put(start, i, base + 'am');
    } else {
      put(start, i, base + 'a');
    }
  }
  at[n] = out.length;
  return { text: capitalize(out, sentenceStart), at };
}

/** The first letter of each sentence as a capital. */
function capitalize(s: string, sentenceStart: boolean): string {
  let up = sentenceStart;
  let out = '';
  for (const c of s) {
    if (up && /[a-z]/.test(c)) {
      out += c.toUpperCase();
      up = false;
      continue;
    }
    if (/[a-z0-9]/.test(c)) up = false;
    else if (/[.?!]/.test(c)) up = true;
    out += c;
  }
  return out;
}

/** The text alone, in Manglish. */
export const manglish = (src: string, sentenceStart = true): string => toManglish(src, sentenceStart).text;

/**
 * Whether a verse starts a sentence: when it is the first, or the verse before it ended one.
 * The verse before is given by its Malayalam text.
 */
export function startsSentence(before: string | null | undefined): boolean {
  if (!before) return true;
  return /[.?!]["'”’)\]]*\s*$/.test(before.trim());
}

/**
 * Manglish for searching: spellings that people write either way count as one. Long and
 * short vowels (aa and a, ee and i, oo and u), doubled letters (kk and k), an h after a
 * consonant (th and t, kh and k), d and t, w and v, f and p. Words stay apart by one space,
 * and everything else but letters is left out. `at` maps each character of the key to its
 * offset in the text it was made from.
 */
export function manglishKey(text: string): { key: string; at: number[] } {
  const lower = text.toLowerCase();
  let key = '';
  const at: number[] = [];
  const push = (c: string, pos: number) => {
    // Doubled letters as one (within a word).
    if (key.length && key[key.length - 1] === c) return;
    key += c;
    at.push(pos);
  };
  for (let k = 0; k < lower.length; k++) {
    let c = lower[k];
    if (!/[a-z]/.test(c)) {
      // Anything between words is one space.
      if (key.length && key[key.length - 1] !== ' ') push(' ', k);
      continue;
    }
    const next = lower[k + 1];
    if (c === 'e' && next === 'e') {
      push('i', k);
      k++;
      continue;
    }
    if (c === 'o' && next === 'o') {
      push('u', k);
      k++;
      continue;
    }
    // An h after a consonant is left out (th, kh, sh, zh, ch); "h" alone stays.
    if (c === 'h' && /[bcdgjklmnprstvz]/.test(lower[k - 1] ?? '')) continue;
    if (c === 'd') c = 't';
    else if (c === 'w') c = 'v';
    else if (c === 'f') c = 'p';
    push(c, k);
  }
  if (key.endsWith(' ')) {
    key = key.slice(0, -1);
    at.pop();
  }
  return { key, at };
}

/**
 * The keys a search looks for: as typed, and, when typed as several words, also run together,
 * since Malayalam writes many words as one ("nithya jeevan" finds നിത്യജീവൻ, nithyajeevan).
 */
export function manglishQueries(query: string): string[] {
  const key = manglishKey(query).key;
  if (!key) return [];
  const joined = manglishKey(query.replace(/[^a-z]+/gi, '')).key;
  return joined === key ? [key] : [key, joined];
}

/**
 * Where a Manglish search finds itself in a Malayalam text, as [start, end) offsets of the
 * Malayalam. Empty when it is not there.
 */
export function manglishMatches(src: string, query: string): [number, number][] {
  const queries = manglishQueries(query);
  if (queries.length === 0) return [];
  const shown = toManglish(src);
  const { key, at: keyAt } = manglishKey(shown.text);
  const out: [number, number][] = [];
  // The Malayalam offset whose Manglish starts at or before a place in the Manglish.
  const toSource = (pos: number, end: boolean) => {
    let best = end ? src.length : 0;
    for (let k = 0; k <= src.length; k++) {
      if (end ? shown.at[k] >= pos : shown.at[k] <= pos) {
        if (end) return k;
        best = k;
      } else if (!end) break;
    }
    // The first of the letters drawn together with it.
    while (!end && best > 0 && shown.at[best - 1] === shown.at[best]) best--;
    return best;
  };
  for (const q of queries) {
    for (let from = key.indexOf(q); from >= 0; from = key.indexOf(q, from + 1)) {
      const a = keyAt[from];
      const lastKey = from + q.length - 1;
      const b = (keyAt[lastKey + 1] ?? shown.text.length);
      // The Manglish letters the match covers, as far as the next letter of the key.
      let end = b;
      while (end > a && !/[a-z]/i.test(shown.text[end - 1])) end--;
      out.push([toSource(a, false), toSource(end, true)]);
    }
  }
  return out.sort((x, y) => x[0] - y[0]);
}
