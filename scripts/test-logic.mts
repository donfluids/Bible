// Tests of the app's logic that once went wrong without anyone seeing: which Greek or
// Hebrew word a tapped word stands for, the word sheet's chips and headline, reading
// settings and saved card designs back, search order and filters, Malayalam search
// spelling, verse text, the Malayalam meanings of the database build, and patterns that
// must stay fast on long text.
//
//   npx tsx scripts/test-logic.mts
import { readFileSync as readVoiceFile } from 'node:fs';
import { MODEL_RATE, PLAY_RATE, joinPhrases, modelInput, openSpeech, paceFor, wavFile } from '../src/builtinVoice/core';
import { plainMorph } from '../src/morph';
import assert from 'node:assert/strict';
import { describeVoice, groupVoices, voicesFor, voicesOrIndian } from '../src/voiceLabels';
import { groupForms, isTaBaseForm, taStem } from './lib/forms.mjs';
import { addPoint, decodeInk, encodeInk, packSteps, pageHeight, parseInk, pathOf, strokePath, touchesStroke, unpackSteps } from '../src/ink';
import { FEEDBACK_NEVER, deviceLine, feedbackCardDue, feedbackDueFrom, feedbackLater, mailtoUrl } from '../src/feedback';
import { cleanLook, ownPhotoIn, rebasePhoto, savedCopyIn } from '../src/lookClean';
import { makeBackup, mergePages, mergeSaved, readBackup } from '../src/notebookBackup';
import { inkPageHtml, typedPageHtml } from '../src/pagePdf';
import { hindiPattern } from '../src/hindiSearch';
import { matchRanges } from '../src/searchMatch';
import { malayalamPattern } from '../src/malayalamSearch';
import { manglish, manglishKey, manglishMatches, manglishQueries, startsSentence, toManglish } from '../src/manglish';
import { countCrossRefs, getBeside, getCrossRefs, getIntro } from '../src/queries';
import { findReferences, parseReference } from '../src/refs';
import { newTestamentFirst, refInScope, scopeCounts } from '../src/searchScope';
import { cleanSettings } from '../src/settingsClean';
import { EDITIONS, besideBible, besideChoice } from '../src/editions';
import { flattenVerse, parseSegments } from '../src/text';
import type { Book, OriginalWord, Rendering } from '../src/types';
import { headlineWords, sameSpelling, topRenderings, wordsInVerse } from '../src/wordChoice';

let passed = 0;
const failures: string[] = [];
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
  } catch (e) {
    failures.push(`${name}: ${(e as Error).message.split('\n')[0]}`);
  }
}

// --- The word a tapped word stands for (John 1:1 has λόγος three times) ---
const w = (text: string, strongs: string, morph = 'N-NSM'): OriginalWord => ({ text, strongs, morph, translit: '', gloss: '' }) as unknown as OriginalWord;
const john1 = [w('Ἐν', 'G1722', 'PREP'), w('λόγος,', 'G3056'), w('λόγος', 'G3056'), w('θεόν,', 'G2316', 'N-ASM'), w('λόγος.', 'G3056')];
test('the 2nd of 3 gets the 2nd λόγος', () => assert.deepEqual(wordsInVerse(john1, 'G3056', [1, 3]).map((x) => x.text), ['λόγος']));
test('the 3rd of 3 gets the 3rd', () => assert.deepEqual(wordsInVerse(john1, 'G3056', [2, 3]).map((x) => x.text), ['λόγος.']));
test('counts that differ: each form once, punctuation aside', () => assert.equal(wordsInVerse(john1, 'G3056', [0, 2]).length, 1));
test('no position: each form once', () => assert.equal(wordsInVerse(john1, 'G3056').length, 1));
test('different forms both shown', () => {
  const v = [w('σκοτίᾳ', 'G4653', 'N-DSF'), w('σκοτία', 'G4653', 'N-NSF')];
  assert.equal(wordsInVerse(v, 'G4653').length, 2);
});
test('a position past the end does not crash', () => assert.ok(wordsInVerse(john1, 'G3056', [7, 3]).length >= 1));
test('transliterations compare without accents', () => assert.ok(sameSpelling('skotía', 'skotia') && !sameSpelling('logos', 'theos')));

// --- The word sheet's chips and headline ---
const r = (word: string, count: number): Rendering => ({ word, count }) as Rendering;
test('a bare "the" after the first is no chip', () => assert.deepEqual(topRenderings([r('God', 1051), r('of God', 92), r('the', 12), r("God's", 11)], 5).map((x) => x.word), ['God', 'of God', "God's"]));
test('"the" first stays (it is ὁ)', () => assert.equal(topRenderings([r('the', 9000), r('a', 50)], 5)[0].word, 'the'));
test('one-off renderings below 1% go', () => assert.deepEqual(topRenderings([r('love', 500), r('charity', 20), r('kindness', 2)], 5).map((x) => x.word), ['love', 'charity']));
test('headline: a second word when it is a real alternative', () => assert.deepEqual(headlineWords([r('ദൈവം', 900), r('ദേവന്മാർ', 100)]), ['ദൈവം', 'ദേവന്മാർ']));
test('headline: not another form of the first', () => assert.deepEqual(headlineWords([r('ജനം', 600), r('ജനത്തെ', 300)]), ['ജനം']));

// --- Settings read back ---
const defaults = { fontSize: 19, readSpeed: 1, theme: 'system', serif: false, bookmarks: [] as unknown[], notes: {} as Record<string, string> };
const sizes = [15, 17, 19, 21, 24, 28, 32, 36];
test('a value of the wrong kind falls back', () => {
  const s = cleanSettings({ serif: 'yes', bookmarks: {}, notes: [], theme: 3 } as never, defaults, sizes);
  assert.deepEqual([s.serif, Array.isArray(s.bookmarks), Array.isArray(s.notes), s.theme], [false, true, false, 'system']);
});
test('text size and speed stay in range', () => {
  const s = cleanSettings({ fontSize: 1e6, readSpeed: -3 }, defaults, sizes);
  assert.deepEqual([s.fontSize, s.readSpeed], [36, 0.5]);
});
test('a missing size takes the default', () => assert.equal(cleanSettings({ fontSize: 0 }, defaults, sizes).fontSize, 19));
test('good values are kept', () => assert.equal(cleanSettings({ serif: true, fontSize: 24 }, defaults, sizes).fontSize, 24));

// --- Saved card designs read back ---
const DOCS = 'file:///data/user/0/app/files/card-photos/';
const CACHE = 'file:///data/user/0/app/cache/';
const known = (id: string) => ['paper', 'rose'].includes(id);
const own = (u: string) => ownPhotoIn(u, DOCS, CACHE);
test('an unknown design is dropped', () => assert.equal(cleanLook({ design: 'evil' } as never, known, own), null));
test('fields out of range are corrected', () => {
  const l = cleanLook({ design: 'rose', strength: 9, veil: 'x', place: 'left', colour: 'red', extras: 'no' } as never, known, own)!;
  assert.deepEqual([l.strength, l.veil, l.place, l.colour, l.extras], [2, 'light', 'middle', undefined, true]);
});
test('the app\'s own photo copy is kept', () => assert.equal(cleanLook({ design: 'paper', photo: `${DOCS}abc123.jpg` } as never, known, own)!.photo, `${DOCS}abc123.jpg`));
test('a path out of the photo folder is refused', () => {
  for (const p of [`${DOCS}../SQLite/notes.db`, 'file:///data/user/0/app/files/SQLite/x.db', `${DOCS}sub/a.jpg`, `${CACHE}../files/x`])
    assert.equal(cleanLook({ design: 'paper', photo: p } as never, known, own)!.photo, undefined, p);
});
test('only own copies may be deleted', () => {
  assert.ok(savedCopyIn(`${DOCS}abc.jpg`, DOCS));
  assert.ok(!savedCopyIn(`${CACHE}ImagePicker/abc.jpg`, DOCS));
  assert.ok(!savedCopyIn(`${DOCS}..%2Fx.jpg`, DOCS));
});

// --- Search order and filters ---
const testament = new Map<number, 'OT' | 'NT'>([...Array(66)].map((_, i) => [i + 1, i < 39 ? 'OT' : 'NT']));
const hits = [{ book: 1, chapter: 1, verse: 1 }, { book: 19, chapter: 23, verse: 1 }, { book: 43, chapter: 3, verse: 16 }, { book: 62, chapter: 4, verse: 8 }, { book: 19, chapter: 1, verse: 2 }];
test('New Testament first, each part in book order', () => assert.deepEqual(newTestamentFirst(hits, testament).map((x) => x.book), [43, 62, 1, 19, 19]));
test('filters with counts', () => assert.deepEqual(scopeCounts(hits, testament).slice(0, 4), [{ scope: 'all', n: 5 }, { scope: 'NT', n: 2 }, { scope: 'OT', n: 3 }, { scope: 19, n: 2 }]));
test('a book filter keeps that book', () => assert.equal(hits.filter((h) => refInScope(h, 19, testament)).length, 2));
test('no filters for one match', () => assert.deepEqual(scopeCounts(hits.slice(0, 1), testament), []));

// --- Malayalam search spelling ---
const finds = (query: string, text: string) => new RegExp(malayalamPattern(query)!.source).test(text);
test('ആത്മാവ് finds ആത്മാവു', () => assert.ok(finds('ആത്മാവ്', 'ദൈവത്തിന്റെ ആത്മാവു വെള്ളത്തിൻ')));
test('കൽപിച്ചു finds കല്പിച്ചു', () => assert.ok(finds('കൽപിച്ചു', 'ദൈവം കല്പിച്ചു')));
test('അവൻ does not find അവന്നു', () => assert.ok(!finds('അവൻ', 'അവന്നു കൊടുത്തു')));
test('signs in the query are taken as letters', () => {
  assert.doesNotThrow(() => malayalamPattern('ദൈവം (.*+?[ ]'));
  assert.ok(!finds('ദൈവം.*', 'ദൈവം വചനം'));
});
test('an English query is not a Malayalam pattern', () => assert.equal(malayalamPattern('love'), null));

// --- Verse text ---
test('the KJV ¶ is left out', () => assert.equal(flattenVerse('¶ There was a man'), 'There was a man'));
test('tags become word runs, a compound with its choices', () => {
  const segs = parseSegments({ book: 43, text: 'നിത്യജീവൻ ഉണ്ടാകും', tags: `0,${'നിത്യജീവൻ'.length},2222+166` });
  assert.deepEqual([segs[0].text, segs[0].strongs, segs[0].choices], ['നിത്യജീവൻ', 'G2222', ['G2222', 'G166']]);
});
test('broken tags are skipped', () => assert.doesNotThrow(() => parseSegments({ book: 1, text: 'x', tags: 'a,b,c 0,99,1' })));

// --- The Malayalam meanings of the database build (scripts/lib/forms.mjs) ---
const forms = (list: [string, number][]) => groupForms(list.map(([display, n]) => ({ display, refs: [...Array(n)].flatMap((_, i) => [1, 1 + Math.floor(i / 50), 1 + (i % 50)]) })));
const label = (list: [string, number][]) => forms(list).sort((a: { refs: number[] }, b: { refs: number[] }) => b.refs.length - a.refs.length)[0].display;
test('Jerusalem: the plain name, not the locative', () => assert.equal(label([['യെരൂശലേമിൽ', 236], ['യെരൂശലേമിലേക്കു', 83], ['യെരൂശലേമിന്റെ', 62], ['യെരൂശലേം', 53]]), 'യെരൂശലേം'));
test('Christ: the head in ു', () => assert.equal(label([['ക്രിസ്തുവിൽ', 80], ['ക്രിസ്തുവിന്റെ', 70], ['ക്രിസ്തു', 60]]), 'ക്രിസ്തു'));
test('people: ജനം and ജനത്തെ are one word', () => assert.equal(forms([['ജനം', 275], ['ജനത്തെ', 606]]).length, 1));
test('a verb keeps its commonest form', () => assert.equal(label([['വന്നു', 500], ['വന്നപ്പോൾ', 80], ['വരുന്നു', 40]]), 'വന്നു'));
test('Tamil: two-letter stems are not grouped', () => assert.equal(groupForms([{ display: 'கல்', refs: [1, 1, 1] }, { display: 'கலை', refs: [1, 1, 2] }], taStem, isTaBaseForm).length, 2));

// --- Handwritten pages (src/ink.ts) ---
const strokeA = { c: 1, w: 3, p: [10, 20, 30, 25, 60, 40] };
const strokeH = { c: -1, w: 18, p: [100, 300, 400, 300] };
test('ink is read back as written', () => assert.deepEqual(parseInk(JSON.stringify(encodeInk({ strokes: [strokeA, strokeH] }))).strokes, [strokeA, strokeH]));
test('ink is stored as steps, written as letters', () => assert.deepEqual(unpackSteps((encodeInk({ strokes: [strokeA] }) as { s: [number, number, string][] }).s[0][2], 100), [10, 20, 20, 5, 30, 15]));
test('letters hold any step', () => {
  const values = [0, 1, -1, 15, -16, 16, -17, 600, -600, 123456, -999999];
  assert.deepEqual(unpackSteps(packSteps(values), 100), values);
});
test('a small step is one letter', () => assert.equal(packSteps([3, -2, 15, -16]).length, 4));
test('letters it could not have written are refused', () => assert.deepEqual([unpackSteps('AB"', 100), unpackSteps('g', 100), unpackSteps('A'.repeat(20), 10)], [null, null, null]));
test('a page saved by 0.4.16 (steps as numbers) is read', () => assert.deepEqual(decodeInk({ v: 1, s: [{ c: 1, w: 3, d: [10, 20, 20, 5, 30, 15] }] }).strokes, [strokeA]));
test('a damaged stroke in letters is left out', () => assert.deepEqual(decodeInk({ v: 2, s: [[0, 3, 'A!'], [7, 3, 'AA'], [0, 3, 'CE']] }).strokes, [{ c: 0, w: 3, p: [1, 2] }]));
test('the letters take under half the room of numbers', () => {
  const page = { strokes: [...Array(200)].map((_, i) => ({ c: 0, w: 3, p: [...Array(60)].flatMap((__, j) => [(i * 7 + j * 3) % 600, i * 20 + (j % 5)]) })) };
  const numbers = JSON.stringify({ v: 1, s: page.strokes.map((st) => ({ c: st.c, w: st.w, d: st.p.map((v, k) => v - (k >= 2 ? st.p[k - 2] : 0)) })) }).length;
  assert.ok(JSON.stringify(encodeInk(page)).length < numbers / 2, `${JSON.stringify(encodeInk(page)).length} vs ${numbers}`);
});
test('damaged strokes are left out, good ones kept', () => {
  const raw = { v: 1, s: [{ c: 7, w: 3, d: [1, 1] }, { c: 0, w: 'x', d: [1, 1] }, { c: 0, w: 3, d: [1] }, { c: 0, w: 3, d: [1, 'a'] }, { c: 0, w: 3, d: [5, 5, 1, 1] }, null, 'x'] };
  assert.deepEqual(decodeInk(raw).strokes, [{ c: 0, w: 3, p: [5, 5, 6, 6] }]);
});
test('ink that is not a page reads as an empty page', () => assert.deepEqual([decodeInk(null).strokes, decodeInk([1, 2]).strokes, decodeInk({ s: 'no' }).strokes], [[], [], []]));
test('ink text that is not JSON throws (the store keeps it aside)', () => assert.throws(() => parseInk('{')));
test('points off the page are refused', () => assert.equal(decodeInk({ s: [{ c: 0, w: 3, d: [5000, 10] }] }).strokes.length, 0));
test('a pen held still adds no points', () => {
  const p: number[] = [];
  addPoint(p, 10, 10);
  addPoint(p, 10.4, 10.3);
  addPoint(p, 20, 10);
  assert.deepEqual(p, [10, 10, 20, 10]);
});
test('the eraser finds a stroke it passes over, not one beside it', () => assert.ok(touchesStroke(strokeH, 250, 305, 10) && !touchesStroke(strokeH, 250, 340, 10)));
test('a stroke path has no NaN', () => assert.ok(!/NaN|undefined/.test(strokePath(strokeA.p) + strokePath([5, 5]) + strokePath([1, 2, 3, 4]))));
test('the page grows below the writing', () => assert.equal(pageHeight({ strokes: [{ c: 0, w: 3, p: [0, 2000] }] }, 800), 2500));

// --- Side by side: the other Bible beside each verse, both ways (needs the built databases) ---
const { DatabaseSync } = await import('node:sqlite');
const { existsSync: exists, readdirSync: list } = await import('node:fs');
const DB_DIR = new URL('../assets/db/', import.meta.url).pathname;
// Verses the edition's Bible does not have (Acts 15:34 and 28:29, Romans 16:24 in the Malayalam).
const NOT_IN = new Set(['MAL 44:15:34', 'MAL 44:28:29', 'MAL 45:16:24']);
for (const [ed, native] of [['ml', 'MAL'], ['ta', 'TAM']] as const) {
  const file = exists(DB_DIR) ? list(DB_DIR).find((f) => f.startsWith(`bible-${ed}`) && f.endsWith('.db')) : undefined;
  if (!file) continue;
  const raw = new DatabaseSync(DB_DIR + file, { readOnly: true });
  const db = { getAllAsync: async (q: string, ...a: unknown[]) => raw.prepare(q).all(...(a.flat() as never[])), getFirstAsync: async (q: string, ...a: unknown[]) => raw.prepare(q).get(...(a.flat() as never[])) ?? null } as never;
  const problems: string[] = [];
  const chapters = raw.prepare('SELECT DISTINCT book, chapter FROM verse_map WHERE translation = ?').all(native) as { book: number; chapter: number }[];
  for (const { book, chapter } of chapters) {
    for (const [from, to] of [[native, 'KJV'], ['KJV', native]] as const) {
      const verses = (raw.prepare('SELECT verse FROM verses WHERE translation = ? AND book = ? AND chapter = ? AND verse > 0 AND omitted = 0').all(from, book, chapter) as { verse: number }[]).map((r) => r.verse);
      const beside = await getBeside(db, from, to, book, chapter, verses);
      for (const v of verses) if (!beside.get(v)?.length && !NOT_IN.has(`${to} ${book}:${chapter}:${v}`)) problems.push(`${from} ${book}:${chapter}:${v}`);
      // Each verse is found again from the verses beside it.
      if (from !== native) continue;
      for (const v of verses)
        for (const k of beside.get(v) ?? []) {
          const back = await getBeside(db, 'KJV', native, k.book, k.chapter, [k.verse]);
          if (!(back.get(k.verse) ?? []).some((m) => m.book === book && m.chapter === chapter && m.verse === v)) problems.push(`${native} ${book}:${chapter}:${v} and back`);
        }
    }
  }
  test(`${ed} side by side: every verse of the renumbered chapters has its partner, both ways`, () => assert.deepEqual(problems.slice(0, 5), []));
  // Cross references: John 3:16 leads first to Romans 5:8, quoted in the edition's own Bible.
  const john316 = await getCrossRefs(db, native, { book: 43, chapter: 3, verse: 16 });
  test(`${ed} cross references of John 3:16, strongest first, in ${native}`, () => {
    assert.deepEqual(john316[0].start, { book: 45, chapter: 5, verse: 8 });
    assert.ok(john316.length >= 5 && john316.length <= 12, `${john316.length}`);
    const script = native === 'MAL' ? /[\u0D00-\u0D7F]/ : /[\u0B80-\u0BFF]/;
    assert.ok(john316.every((c) => c.verses.length > 0 && c.verses.every((v) => script.test(v.text))), 'every reference quoted in the edition\'s own Bible');
  });
  test(`${ed} a range is quoted in part and counted`, () => {
    const range = john316.find((c) => c.end.verse > c.start.verse);
    assert.ok(range && range.verses.length === Math.min(3, range.end.verse - range.start.verse + 1));
  });
  test(`${ed} the count in the verse menu matches the list`, async () => assert.equal(await countCrossRefs(db, native, { book: 43, chapter: 3, verse: 16 }), john316.length));
  // Parallel passages: Matthew 8:28 (the Gadarenes) is told in Mark 5 and Luke 8; Psalm 18,
  // numbered from its title in the source, meets 2 Samuel 22 at the same verses.
  const gadarenes = await getCrossRefs(db, native, { book: 40, chapter: 8, verse: 28 }, 'parallels');
  test(`${ed} parallel passages of Matthew 8:28: Mark 5:1-3 and Luke 8:26-27`, () =>
    assert.deepEqual(gadarenes.map((c) => [c.start, c.end]), [
      [{ book: 41, chapter: 5, verse: 1 }, { book: 41, chapter: 5, verse: 3 }],
      [{ book: 42, chapter: 8, verse: 26 }, { book: 42, chapter: 8, verse: 27 }],
    ]));
  test(`${ed} parallel passages of Psalm 18:2 in KJV numbering: 2 Samuel 22:2-3`, async () => {
    const psalm = await getCrossRefs(db, 'KJV', { book: 19, chapter: 18, verse: 2 }, 'parallels');
    assert.deepEqual(psalm.map((c) => [c.start.book, c.start.chapter, c.start.verse, c.end.verse]), [[10, 22, 2, 3]]);
  });
  // Book introductions: in the interface language, English when asked for another.
  test(`${ed} the introduction to Mark in ${ed === 'ml' ? 'Malayalam' : 'Tamil'} and in English`, async () => {
    const own = await getIntro(db, 41, ed);
    const english = await getIntro(db, 41, 'en');
    const script = ed === 'ml' ? /[\u0D00-\u0D7F]/ : /[\u0B80-\u0BFF]/;
    assert.ok(own && script.test(own.about[0]) && english && /^[\x00-\u2100]*$/.test(english.about.join(' ')));
    assert.deepEqual(own.outline.map((s) => s.from), english.outline.map((s) => s.from));
    assert.equal((await getIntro(db, 41, 'xx'))?.about[0], english.about[0]);
  });
}

// --- Notebook backup and restore (src/notebookBackup.ts), page PDFs (src/pagePdf.ts) ---
const typedPage = { id: 'abc1', title: 'Sunday', body: 'John 3:16', created: 1000, updated: 2000 };
const handPage = { id: 'abc2', title: '', body: '', created: 1000, updated: 3000, ink: { paper: 'lined' as const, strokes: 1 } };
const handInk = { strokes: [{ c: 2, w: 3, p: [10, 80, 40, 90] }] };
const backupText = makeBackup([typedPage, handPage], (id) => (id === 'abc2' ? handInk : null), 'ml', null, new Date(0));
test('a backup is read back, typed and handwritten pages with their strokes', () => {
  const b = readBackup(backupText);
  assert.deepEqual(b.pages, [typedPage, handPage]);
  assert.deepEqual(b.ink.get('abc2'), handInk);
});
test('a backup says which app made it, the four-language app too', () => {
  assert.equal(readBackup(backupText).edition, 'ml');
  assert.equal(readBackup(makeBackup([typedPage], () => null, 'all', null, new Date(0))).edition, 'all');
  assert.equal(readBackup(JSON.stringify({ kind: 'riversresearch-notebook', edition: 'xx', pages: [] })).edition, null);
});
test('a file that is not a backup is refused', () => {
  for (const text of ['{', '[]', '{"kind":"other","pages":[]}', '{"kind":"riversresearch-notebook"}']) assert.throws(() => readBackup(text), text);
});
test('pages that are not pages are left out', () => {
  const b = readBackup(JSON.stringify({ kind: 'riversresearch-notebook', pages: [null, 'x', { id: '../x', title: 'a' }, { id: 'ok1', title: 'Kept', body: 7 }, { id: 'ok1', title: 'Twice' }, { id: 'ok2', title: '', body: '' }] }));
  assert.deepEqual(b.pages.map((p) => [p.id, p.title, p.body]), [['ok1', 'Kept', '']]);
});
test('a restore adds new pages, takes newer copies and keeps the rest; nothing is deleted', () => {
  const here = [
    { id: 'abc1', title: 'Sunday (edited here)', body: '', created: 1000, updated: 9000 },
    { id: 'abc2', title: 'old', body: 'x', created: 1000, updated: 100 },
    { id: 'mine', title: 'Only here', body: '', created: 1, updated: 1 },
  ];
  const m = mergePages(here, readBackup(backupText).pages);
  assert.deepEqual([m.added, m.updated, m.kept, m.taken], [0, 1, 1, ['abc2']]);
  assert.deepEqual(m.pages.map((p) => p.title), ['Sunday (edited here)', '', 'Only here']);
});
test('a page PDF escapes what was typed', () => {
  const html = typedPageHtml('<b>x</b>', [{ pieces: [{ text: 'a & <i>' }, { text: 'John 3:16', ref: true }], quotes: [{ text: 'For God', more: 2 }] }], '— KJV', (n) => `${n} more`);
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;') && html.includes('a &amp; &lt;i&gt;') && html.includes('class="ref">John 3:16') && html.includes('2 more') && !html.includes('<i>'));
});
test('a long handwritten page runs on over several PDF pages', () => {
  const long = { strokes: [{ c: 0, w: 3, p: [10, 10, 20, 3000] }] };
  assert.ok((inkPageHtml('T', long, 'lined').match(/<svg class="sheet"/g) ?? []).length >= 3);
  assert.equal((inkPageHtml('', handInk, 'plain').match(/<svg class="sheet"/g) ?? []).length, 1);
});
test('a PDF sheet carries only the strokes that cross it', () => {
  // 40 lines of writing a sheet apart from each other: each sheet has its own, not all 40.
  const lines = { strokes: [...Array(40)].map((_, i) => ({ c: 0, w: 3, p: [10, i * 900 + 50, 300, i * 900 + 60] })) };
  const html = inkPageHtml('', lines, 'plain');
  const sheets = (html.match(/<svg class="sheet"/g) ?? []).length;
  assert.ok(sheets >= 35, `${sheets} sheets`);
  assert.ok((html.match(/<path /g) ?? []).length <= 80, 'each stroke on one or two sheets');
});
test('restored times are no later than now, and a page with none is the oldest', () => {
  const b = readBackup(JSON.stringify({ kind: 'riversresearch-notebook', edition: 'ta', pages: [{ id: 'fut1', title: 'Future', updated: 99999999999999 }, { id: 'none1', title: 'No time' }] }));
  assert.ok(b.pages[0].updated <= Date.now());
  assert.equal(b.pages[1].updated, 1);
  assert.equal(b.edition, 'ta');
  const m = mergePages([{ id: 'none1', title: 'Newer here', body: '', created: 5, updated: 5 }], b.pages);
  assert.equal(m.pages.find((p) => p.id === 'none1')!.title, 'Newer here');
});
test('a saved card look never points at a web or content address', () => {
  for (const p of ['https://example.com/a.jpg', 'content://media/external/images/1', 'http://x/y.jpg'])
    assert.equal(cleanLook({ design: 'paper', photo: p } as never, known, own)!.photo, undefined, p);
});

// --- Patterns that must stay fast on long text ---
const books = [{ id: 43, osis: 'John', name: 'John', testament: 'NT', chapters: 21, names: {} }] as Book[];
// Each takes milliseconds now; the slow patterns these guard against took seconds or minutes.
const fast = (name: string, fn: () => void, ms = 1000) =>
  test(name, () => {
    const t = Date.now();
    fn();
    assert.ok(Date.now() - t < ms, `took ${Date.now() - t} ms`);
  });
// 400 spaces: instant now; over 10 s if spaces were no longer squeezed (minutes beyond).
fast('a long search with spaces', () => parseReference(' '.repeat(400) + 'x', books));
fast('a long search of words', () => parseReference('love '.repeat(1000) + 'x', books));
fast('a long notebook page', () => findReferences('John 3:16 and some words 1 2 3 '.repeat(500), books));
fast('a long handwritten page read back', () => parseInk(JSON.stringify(encodeInk({ strokes: [...Array(3000)].map((_, i) => ({ c: 0, w: 3, p: [...Array(100)].flatMap((__, j) => [j * 5 % 600, i + j]) })) }))));
// A long handwritten page, once open: a new stroke, the save before it is written and an
// eraser touch each cost a fraction of a millisecond (they took 3 to 50 ms when every
// stroke was worked through again).
{
  const page = [...Array(3000)].map((_, i) => ({ c: i % 3, w: 3, p: [...Array(60)].flatMap((__, j) => [((i * 37) % 560) + (j % 30), Math.floor(i / 12) * 36 + (j % 7)]) }));
  page.forEach(pathOf);
  encodeInk({ strokes: page });
  fast('a long handwritten page: paths, saving and the eraser after a new stroke', () => {
    const next = [...page, { c: 0, w: 3, p: [1, 9000, 2, 9001] }];
    next.forEach(pathOf);
    encodeInk({ strokes: next });
    next.filter((st) => touchesStroke(st, 300, 4000, 10));
    // The slow way took 3 to 50 ms on this machine; the limit leaves room for a busy one.
  }, 150);
}
fast('a long Malayalam search', () => new RegExp(malayalamPattern('ൻ്റ'.repeat(200))!.source).test('ന്റ'.repeat(5000)));


test('the mail link carries the address, subject and body, encoded', () => {
  const url = mailtoUrl('a@b.org', 'Feedback: Bible 0.4.21', '\n\n\nSent from Bible & more?');
  assert.equal(url, 'mailto:a@b.org?subject=Feedback%3A%20Bible%200.4.21&body=%0A%0A%0ASent%20from%20Bible%20%26%20more%3F');
  assert.equal(decodeURIComponent(new URL(url).searchParams.get('body') ?? ''), '\n\n\nSent from Bible & more?');
});
test('the device line names the phone, and only what is known', () => {
  assert.equal(deviceLine('android', { Release: '14', Brand: 'samsung', Model: 'SM-S911B' }), 'Android 14, samsung SM-S911B');
  assert.equal(deviceLine('android', {}), 'Android');
  assert.equal(deviceLine('ios', { systemName: 'iOS', osVersion: '18.1' }), 'iOS 18.1');
  assert.equal(deviceLine('web', undefined), 'web');
});
test('the invitation to write comes after a fortnight, waits after Not now, and never after No thanks', () => {
  const day = 24 * 60 * 60 * 1000;
  const start = 1_800_000_000_000;
  const due = feedbackDueFrom(0, start);
  assert.equal(feedbackDueFrom(due, start + day), due);
  assert.equal(feedbackCardDue(due, start + 13 * day), false);
  assert.equal(feedbackCardDue(due, start + 14 * day), true);
  assert.equal(feedbackCardDue(feedbackLater(start + 14 * day), start + 70 * day), false);
  assert.equal(feedbackCardDue(feedbackLater(start + 14 * day), start + 75 * day), true);
  assert.equal(feedbackCardDue(FEEDBACK_NEVER, start + 1000 * day), false);
  assert.equal(feedbackDueFrom(FEEDBACK_NEVER, start), FEEDBACK_NEVER);
});


test('Hindi search: anusvara finds chandrabindu, nukta and joiners are optional', () => {
  const finds = (query: string, text: string) => new RegExp(hindiPattern(query)!.source).test(text);
  assert.ok(finds('मुंह', 'उसके मुँह से'));
  assert.ok(finds('पड', 'वह गिर पड़ा'));
  assert.ok(finds('\u095c', 'वह गिर पड़ा'), 'a precomposed nukta letter');
  assert.ok(finds('वेश्या', 'देश वेश्\u094d\u200dयागमन के कारण'.replace('\u094d\u094d', '\u094d')));
  assert.ok(!finds('प्रेम', 'परमेश्वर'));
  assert.equal(hindiPattern('love'), null);
  assert.doesNotThrow(() => hindiPattern('प्रेम (.*+?[ ]'));
  // The LIKE pattern lets every exact match through.
  const p = hindiPattern('मुंह')!;
  assert.equal(p.like, '%मु_ह%');
});

test('Hindi search: the dot before a stop finds the half nasal of its group, and back', () => {
  const finds = (query: string, text: string) => new RegExp(hindiPattern(query)!.source).test(text);
  assert.ok(finds('मंदिर', 'यहोवा के मन्दिर में'));
  assert.ok(finds('परंतु', 'परन्तु उसने कहा'));
  assert.ok(finds('संबंध', 'उनके सम्बन्ध में'));
  assert.ok(finds('दंड', 'उसको दण्ड मिला'));
  assert.ok(finds('मन्दिर', 'प्रभु के मंदिर में'));
  // Only the nasal of the stop's group: न्ह and म्म are not written with the dot.
  assert.ok(!finds('उंहें', 'उन्हें'));
  assert.ok(!finds('मंबई', 'मन्बई'));
  // The LIKE alternatives let every exact match through, and highlighting finds it.
  const like = (pattern: string) => new RegExp('^' + pattern.replace(/\\(.)|([%_])|([^%_\\]+)/g, (_, esc, w, lit) => (esc ? esc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : w === '%' ? '.*' : w === '_' ? '.' : lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))) + '$', 's');
  for (const [q, text] of [['मंदिर', 'यहोवा के मन्दिर में'], ['आनंद', 'बड़ा आनन्द हुआ']]) {
    const hp = hindiPattern(q)!;
    assert.ok(like(hp.like).test(text), `LIKE ${hp.like}`);
    assert.ok(hp.alternatives.some((a) => like(a).test(text)), `alternatives for ${q}`);
    assert.deepEqual(matchRanges(text, q).length, 1, `highlight ${q}`);
  }
});

test('word sheet grammar in plain words, in each interface language', () => {
  assert.equal(plainMorph('N-DSF', false, 'en'), 'noun, singular');
  assert.equal(plainMorph('V-AAI-3P', false, 'ml'), 'ക്രിയ, ബഹുവചനം');
  assert.equal(plainMorph('HR/Ncfsa', true, 'en'), 'preposition + noun, singular');
  assert.equal(plainMorph('HNpm', true, 'hi'), 'नाम');
  assert.equal(plainMorph('PREP', false, 'ta'), 'முன்னிடைச்சொல்');
  assert.equal(plainMorph('', false, 'en'), '');
});

test('a Google network voice is online and coded, an iPhone voice is named', () => {
  const g = describeVoice({ identifier: 'en-us-x-tpc-network', name: 'en-us-x-tpc-network', quality: 'Enhanced', language: 'en-US' });
  assert.deepEqual([g.online, g.code, g.friendly, g.enhanced], [true, 'tpc', null, true]);
  const a = describeVoice({ identifier: 'com.apple.voice.enhanced.en-US.Samantha', name: 'Samantha', quality: 'Enhanced', language: 'en-US' });
  assert.deepEqual([a.online, a.code, a.friendly, a.enhanced], [false, null, 'Samantha', true]);
});
test('voices are filtered by language, the phone\'s own first', () => {
  const list = voicesFor(
    [
      { identifier: 'ml-in-x-mle-network', name: 'ml-in-x-mle-network', quality: 'Enhanced', language: 'ml_IN' },
      { identifier: 'en-us-x-tpc-local', name: 'en-us-x-tpc-local', quality: 'Default', language: 'en-US' },
      { identifier: 'ml-in-x-mle-local', name: 'ml-in-x-mle-local', quality: 'Default', language: 'ml-IN' },
    ],
    ['ml'],
  );
  assert.deepEqual(list.map((v) => v.identifier), ['ml-in-x-mle-local', 'ml-in-x-mle-network']);
});

test('voices group by accent, India first, the phone\'s own before online', () => {
  const groups = groupVoices(
    voicesFor(
      [
        { identifier: 'en-us-x-tpc-network', name: 'en-us-x-tpc-network', quality: 'Enhanced', language: 'en-US' },
        { identifier: 'en-gb-x-gba-local', name: 'en-gb-x-gba-local', quality: 'Default', language: 'en-GB' },
        { identifier: 'en-in-x-ene-network', name: 'en-in-x-ene-network', quality: 'Enhanced', language: 'en-IN' },
        { identifier: 'en-in-x-enc-local', name: 'en-in-x-enc-local', quality: 'Default', language: 'en_IN' },
        { identifier: 'en-us-x-iob-local', name: 'en-us-x-iob-local', quality: 'Enhanced', language: 'en-US' },
      ],
      ['en'],
    ),
  );
  assert.deepEqual(groups.map((g) => g.region), ['IN', 'GB', 'US']);
  assert.deepEqual(groups[0].voices.map((v) => v.identifier), ['en-in-x-enc-local', 'en-in-x-ene-network']);
  assert.deepEqual(groups[2].voices.map((v) => v.identifier), ['en-us-x-iob-local', 'en-us-x-tpc-network']);
});

test('an iPhone\'s shared Indian voice is offered for Malayalam when none is listed as Malayalam', () => {
  const list = [
    { identifier: 'com.apple.voice.compact.hi-IN.Aman', name: 'Aman', quality: 'Default', language: 'hi-IN' },
    { identifier: 'com.apple.voice.compact.en-US.Samantha', name: 'Samantha', quality: 'Default', language: 'en-US' },
  ];
  const offered = voicesOrIndian(list, ['ml'], true);
  assert.deepEqual(offered.map((v) => [v.friendly, v.fallback, v.tag]), [['Aman', true, 'hi-IN']]);
  assert.equal(voicesOrIndian(list, ['ml'], false).length, 0);
  const own = [...list, { identifier: 'com.apple.voice.compact.ml-IN.Aman', name: 'Aman', quality: 'Default', language: 'ml-IN' }];
  assert.deepEqual(voicesOrIndian(own, ['ml'], true).map((v) => [v.tag, v.fallback]), [['ml-IN', undefined]]);
});

test('the app\'s voice: the speech file gives each verse its phrases, laid out for the model', () => {
  const speech = openSpeech(new Uint8Array(readVoiceFile(new URL('../assets/speech/ml-letters.bin', import.meta.url))));
  const psalm = speech.chapter(19, 23)!;
  // Six verses and the psalm's title (verse 0).
  assert.deepEqual([...psalm.keys()], [0, 1, 2, 3, 4, 5, 6]);
  const first = psalm.get(1)!;
  // "യഹോവ എന്റെ ഇടയനാകുന്നു; എനിക്കു മുട്ടുണ്ടാകയില്ല." is two phrases: a breath, then a full stop.
  assert.deepEqual(first.map((p) => p.rest), [1, 2]);
  assert.ok(first.every((p) => p.sounds.length > 10));
  // The model reads letters (scripts/build-speech.py with Indic Tiny's config): one id for
  // each letter, vowel sign and space of the phrase, its semicolon included.
  assert.equal(first[0].sounds.length, 'യഹോവ എന്റെ ഇടയനാകുന്നു;'.length);
  assert.equal(speech.chapter(67, 1), null);
  assert.equal(speech.chapter(66, 22)!.size, 21);
  const ids = modelInput(Uint8Array.from([14, 15]));
  assert.deepEqual(ids, [0, 14, 0, 15, 0]);
  // The phrases as the model made them, one after the other, then a quarter second before the next verse.
  const verse = joinPhrases([Float32Array.from([0.1, 0.2]), Float32Array.from([0.3])]);
  assert.equal(verse.length, 3 + Math.round(MODEL_RATE * 0.25));
  assert.ok(Math.abs(verse[2] - 0.3) < 1e-6 && verse[3] === 0);
  const wav = wavFile(Float32Array.from([0, 1, -1]));
  assert.equal(wav.length, 44 + 6);
  assert.equal(new DataView(wav.buffer).getUint32(24, true), PLAY_RATE);
  assert.equal(new DataView(wav.buffer).getInt16(46, true), 32767);
  assert.ok(paceFor(1.25) < paceFor(1) && paceFor(0.75) > paceFor(1));
});

test('backup: bookmarks, highlights, marks and notes go in the file, are checked, and are added on restore without replacing', () => {
  const saved = {
    bookmarks: [{ book: 43, chapter: 3, verse: 16, translation: 'KJV' as const, added: 5 }],
    highlights: { '1:1:1': 'yellow' as const, '1:1:2': 'pink' as const },
    marks: [{ id: '17000', translation: 'KJV' as const, book: 19, chapter: 23, from: { verse: 1, offset: 0 }, to: { verse: 1, offset: 9 }, color: 'green' as const, added: 6 }],
    notes: { '43:3:16': 'God so loved' },
  };
  const b = readBackup(makeBackup([], () => null, 'en', saved, new Date(0)));
  assert.deepEqual(b.saved, saved);
  assert.equal(readBackup(makeBackup([], () => null, 'en', null, new Date(0))).saved, null);
  // Malformed items are left out: a book outside 1-66, an unknown colour, a bad key, an empty note, a mark ending before it starts.
  const bad = readBackup(JSON.stringify({ kind: 'riversresearch-notebook', pages: [], saved: {
    bookmarks: [{ book: 67, chapter: 1, verse: 1, translation: 'KJV' }, { book: 1, chapter: 1, verse: 1, translation: 'kjv' }],
    highlights: { '1:1:1': 'red', 'x': 'yellow', '70:1:1': 'blue' },
    notes: { '1:1:1': '  ', '1:1:2': 5 },
    marks: [{ id: '1', translation: 'KJV', book: 1, chapter: 1, from: { verse: 2, offset: 0 }, to: { verse: 1, offset: 3 }, color: 'blue' }],
  } }));
  assert.deepEqual(bad.saved, { bookmarks: [], highlights: {}, marks: [], notes: {} });
  // Restore adds what is missing and keeps what is here.
  const here = { bookmarks: [], highlights: { '1:1:1': 'blue' as const }, marks: [], notes: { '43:3:16': 'mine' } };
  const merged = mergeSaved(here, saved);
  assert.equal(merged.saved.highlights['1:1:1'], 'blue');
  assert.equal(merged.saved.highlights['1:1:2'], 'pink');
  assert.equal(merged.saved.notes['43:3:16'], 'mine');
  assert.equal(merged.saved.bookmarks.length, 1);
  assert.equal(merged.saved.marks.length, 1);
  assert.equal(merged.added, 3);
  assert.equal(mergeSaved(merged.saved, saved).added, 0);
});

test('card looks: a saved photo is found again after iPhone renames the app folder', () => {
  const dir = 'file:///var/mobile/Containers/Data/Application/NEW/Documents/card-photos/';
  assert.equal(rebasePhoto('file:///var/mobile/Containers/Data/Application/OLD/Documents/card-photos/abc1.jpg', dir), `${dir}abc1.jpg`);
  assert.equal(rebasePhoto('file:///var/mobile/Containers/Data/Application/NEW/Library/Caches/pick.jpg', dir), 'file:///var/mobile/Containers/Data/Application/NEW/Library/Caches/pick.jpg');
  assert.equal(rebasePhoto('file:///x/../card-photos/abc1.jpg', dir), 'file:///x/../card-photos/abc1.jpg');
  assert.equal(rebasePhoto('blob:abc', dir), 'blob:abc');
});

test('side by side: the second Bible, chosen per slot, never the one open', () => {
  const ml = EDITIONS.ml;
  const none = { besideEnglish: '', besideIndian: '', lastIndian: '', language: 'en' };
  // Defaults: the KJV beside a Malayalam Bible, the app's own (or the last read) beside an English one.
  assert.equal(besideBible(ml, 'IRV', none), 'KJV');
  assert.equal(besideBible(ml, 'KJV', none), 'MAL');
  assert.equal(besideBible(ml, 'BSB', { ...none, lastIndian: 'OMCV' }), 'OMCV');
  // Chosen: any Bible, two of one language included.
  assert.equal(besideBible(ml, 'IRV', { ...none, besideIndian: 'BSB' }), 'BSB');
  assert.equal(besideBible(ml, 'IRV', { ...none, besideIndian: 'MAL' }), 'MAL');
  assert.equal(besideBible(ml, 'KJV', { ...none, besideEnglish: 'ASV' }), 'ASV');
  // The choice is the Bible open: the slot's default stands in.
  assert.equal(besideBible(ml, 'MAL', { ...none, besideIndian: 'MAL' }), 'KJV');
  assert.equal(besideBible(ml, 'KJV', { ...none, besideIndian: 'KJV', besideEnglish: 'KJV' }), 'MAL');
  // A Bible the app does not carry (a backup from another app) is not chosen.
  assert.equal(besideBible(EDITIONS.ta, 'TAM', { ...none, besideIndian: 'IRV' }), 'KJV');
  assert.equal(besideChoice(EDITIONS.all, 'english', { ...none, language: 'hi' }), 'HIN');
});

// --- Manglish: Malayalam in everyday English letters ---
test('manglish: everyday spelling', () => {
  assert.equal(manglish('ആദിയിൽ വചനം ഉണ്ടായിരുന്നു; വചനം ദൈവത്തോടുകൂടെ ആയിരുന്നു; വചനം ദൈവം ആയിരുന്നു.'),
    'Aadiyil vachanam undaayirunnu; vachanam daivathodukoode aayirunnu; vachanam daivam aayirunnu.');
  assert.equal(manglish('യഹോവ എന്റെ ഇടയനാകുന്നു'), 'Yahova ente idayanaakunnu');
  // ന്റ written three ways (the 1910, the IRV with a joiner, the OMCV with a chillu).
  for (const w of ['എന്റെ', 'എന്‍റെ', 'എൻ്റെ']) assert.equal(manglish(w, false), 'ente', w);
  // A word ending in ് is said with a short u; ് between consonants is not.
  assert.equal(manglish('അതുകൊണ്ട് നിങ്ങൾ', false), 'athukondu ningal');
  assert.equal(manglish('സൃഷ്ടിച്ചു', false), 'srishtichu');
});
test('manglish: capitals at sentence starts only', () => {
  assert.equal(manglish('അവൻ വന്നു. അവൾ പോയി', false), 'avan vannu. Aval poyi');
  assert.equal(startsSentence('അവൻ വന്നു.'), true);
  assert.equal(startsSentence('അവൻ വന്നു;'), false);
  assert.equal(startsSentence(null), true);
});
test('manglish: offsets map the Malayalam to the Manglish', () => {
  const src = 'ലോകത്തെ സ്നേഹിച്ചു.';
  const m = toManglish(src);
  assert.equal(m.at.length, src.length + 1);
  assert.equal(m.at[src.length], m.text.length);
  for (let k = 1; k < m.at.length; k++) assert.ok(m.at[k] >= m.at[k - 1], `at[${k}]`);
  // The second word, by its Malayalam offsets.
  const from = src.indexOf('സ്നേ');
  assert.equal(m.text.slice(m.at[from], m.at[src.length - 1]), 'snehichu');
});
test('manglish: search finds everyday spellings', () => {
  const src = 'തന്റെ ഏകജാതനായ പുത്രനിൽ വിശ്വസിക്കുന്ന ഏവനും നശിച്ചുപോകാതെ നിത്യജീവൻ പ്രാപിക്കേണ്ടതിന്നു ദൈവം അവനെ നല്കുവാൻ തക്കവണ്ണം ലോകത്തെ സ്നേഹിച്ചു.';
  const found = (q: string) => manglishMatches(src, q).map(([a, b]) => src.slice(a, b));
  assert.deepEqual(found('snehichu'), ['സ്നേഹിച്ചു']);
  assert.deepEqual(found('snehicchu'), ['സ്നേഹിച്ചു']);
  assert.deepEqual(found('nithya jeevan'), ['നിത്യജീവൻ']);
  assert.deepEqual(found('jivan'), ['ജീവൻ']);
  assert.deepEqual(found('loakam'), []);
  assert.equal(manglishKey('Daivathinte').key, manglishKey('deivathinte').key.replace('ei', 'ai'));
  // A word typed as one is not found across two ("avante yeshu" has no "teye").
  assert.deepEqual(manglishMatches('അവന്റെ യേശു', 'teye'), []);
  // Words typed apart are found written together, and the other way only as typed.
  assert.deepEqual(manglishQueries('nithya jeevan'), ['nitya jivan', 'nityajivan']);
  // The end of a match is the end of its word, not a letter of the next ("lokathe ekajaathan").
  const both = 'ലോകത്തെ ഏകജാതൻ';
  assert.deepEqual(manglishMatches(both, 'lokathe').map(([a, b]) => both.slice(a, b)), ['ലോകത്തെ']);
});

// --- Words of Jesus: the ranges kept from the sources' \\wj (needs the built databases) ---
{
  const { DatabaseSync: Sqlite } = await import('node:sqlite');
  const { existsSync: there } = await import('node:fs');
  const dir = new URL('../assets/db/', import.meta.url).pathname;
  const spoken = (file: string, translation: string, book: number, chapter: number, verse: number) => {
    const row = new Sqlite(dir + file, { readOnly: true }).prepare('SELECT text, jesus FROM verses WHERE translation = ? AND book = ? AND chapter = ? AND verse = ?').get(translation, book, chapter, verse) as { text: string; jesus: string };
    return row.jesus ? row.jesus.split(' ').map((p) => { const [a, b] = p.split(',').map(Number); return row.text.slice(a, b); }) : [];
  };
  if (there(dir + 'bible-en.db')) {
    test('words of Jesus: the KJV and WEB keep them, the narration outside', () => {
      // John 3:3: "Jesus answered and said unto him," then His words.
      assert.deepEqual(spoken('bible-en.db', 'KJV', 43, 3, 3), ['Verily, verily, I say unto thee, Except a man be born again, he cannot see the kingdom of God.']);
      assert.ok(spoken('bible-en.db', 'WEB', 43, 3, 3)[0]?.startsWith('“Most certainly'));
      // Narration only (John 3:4).
      assert.deepEqual(spoken('bible-en.db', 'KJV', 43, 3, 4), []);
    });
    test('words of Jesus: carried over to the BSB, LSV and ASV from the KJV', () => {
      // The quotation is red, "Jesus replied" is not.
      assert.deepEqual(spoken('bible-en.db', 'BSB', 43, 3, 3), ['“Truly, truly, I tell you, no one can see the kingdom of God unless he is born again.”']);
      assert.ok(spoken('bible-en.db', 'LSV', 43, 3, 3)[0]?.startsWith('“Truly, truly'));
      // The ASV has no quotation marks: word by word from the KJV.
      assert.deepEqual(spoken('bible-en.db', 'ASV', 43, 3, 3), ['Verily, verily, I say unto thee, Except one be born anew, he cannot see the kingdom of God.']);
      // Someone else's answer in the same verse stays black (a hand correction).
      assert.deepEqual(spoken('bible-en.db', 'BSB', 43, 4, 17), ['“You are correct to say that you have no husband.']);
      assert.deepEqual(spoken('bible-en.db', 'LSV', 40, 22, 21), ['“Render therefore the things of Caesar to Caesar, and the things of God to God”']);
      assert.deepEqual(spoken('bible-en.db', 'BSB', 43, 3, 4), []);
    });
  }
  if (there(dir + 'bible-ml.db')) {
    test('words of Jesus: the Malayalam 1910 marks His words inside the verse', () => {
      const [words] = spoken('bible-ml.db', 'MAL', 43, 3, 3);
      assert.ok(words.startsWith('ആമേൻ, ആമേൻ'), words);
      assert.ok(!words.includes('ഉത്തരം പറഞ്ഞു'), 'the narration after His words stays outside');
    });
    test('words of Jesus: hand corrections to a Bible that marks them itself', () => {
      // Mark 8:29: the Malayalam 1910's source marks Peter's answer; Jesus' question is red.
      assert.deepEqual(spoken('bible-ml.db', 'MAL', 41, 8, 29), ['എന്നാൽ നിങ്ങൾ എന്നെ ആർ എന്നു പറയുന്നു']);
    });
    test('words of Jesus: carried over to the OMCV from the Malayalam 1910', () => {
      assert.deepEqual(spoken('bible-ml.db', 'OMCV', 43, 3, 3), ['“ഞാൻ താങ്കളോട് സത്യം സത്യമായി പറയട്ടെ: വീണ്ടും ജനിച്ചില്ല എങ്കിൽ ദൈവരാജ്യം കാണാൻ ആർക്കും കഴിയുകയില്ല”']);
      // Mark 8:29: His question red, Peter's answer not.
      const words = spoken('bible-ml.db', 'OMCV', 41, 8, 29);
      assert.equal(words.length, 2);
      assert.ok(!words.some((w) => w.includes('ക്രിസ്തു')), words.join(' | '));
    });
  }
}

if (failures.length) {
  console.log(`${failures.length} failed, ${passed} passed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log(`all ${passed} logic tests passed`);
