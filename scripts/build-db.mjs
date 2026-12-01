// Builds the per-edition databases from the sources fetched by scripts/fetch-data.sh.
//
//   npm run fetch-data
//   npm run build-db              # both editions
//   node scripts/build-db.mjs ml  # one edition
//
// Editions (see src/edition.ts): "en" bundles the KJV, the Berean Standard Bible, the
// WEB, the Literal Standard Version and the American Standard Version into
// assets/db/bible-en.db; "ml" bundles the Malayalam Sathyavedapusthakam and the English
// Bibles but the WEB into assets/db/bible-ml.db; "ta" the Tamil IRV and the same into bible-ta.db.
//
// Output schema (all text is UTF-8):
//   books(id, osis, name, testament, chapters)
//   book_names(translation, book, name)   book names in each translation's own language
//   verses(translation, book, chapter, verse, text, tags, omitted, para, jesus)
//     para = the break that precedes the verse: '' none, 'p' new paragraph, 'b' blank
//            line, 'q0' 'q1' 'q2' a poetry line at that indent level
//     text = the verse as plain text. Poetry and paragraph breaks inside a verse are
//            newlines; an indented poetry line starts with one em space per level.
//            For an omitted verse (WEB, ASV and BSB: a verse the translation leaves out) text
//            holds the translators' footnote and omitted = 1; for a verse a translation joins
//            to the one before it (OMCV "\v 17-18"), omitted = 2 and text is that verse's number
//     tags = Strong's tags as "gap,length,number" triples separated by spaces, e.g.
//            "7,9,7225 1,3,430 1,7,1254": gap is the number of characters since the
//            end of the previous tag (or the start of the verse), length is the tagged
//            span in characters, number is the Strong's number without its letter.
//            The letter is H for Old Testament books and G for New Testament books.
//     jesus = the words of Jesus where the source marks them (USFM \wj: the KJV, WEB, the
//            Malayalam 1910 and IRV, the Tamil and Hindi IRV), and for the BSB, LSV, ASV and
//            OMCV carried over from the KJV or Malayalam 1910 (scripts/lib/red-letters.mjs), as "start,end" character
//            offsets into text separated by spaces; '' where there are none
//     verse 0 holds a Psalm's title line (USFM \d) when the chapter has one
//   headings(translation, book, chapter, before_verse, text)
//     section headings that sit between verses (the acrostic labels in WEB Psalm 119)
//   notes(translation, book, chapter, verse, n, pos, kind, text)
//     translators' footnotes (kind f) and cross references (kind x); pos is the character
//     offset in the verse text where the note marker belongs
//   renderings(strongs, translation, word, count, refs)
//     how a Strong's number is rendered in a translation: the English word or phrase,
//     how many verses use it, and those verses packed like concordance.refs. Malayalam
//     forms of one word (ദൈവം, ദൈവമായ, ദൈവത്തിന്റെ …) are grouped under the shortest
//   strongs(id, lemma, translit, pron, derivation, definition, kjv_usage, lemma_plain, translit_plain, gloss)
//     lemma_plain and translit_plain are lowercase with accents, vowel points and
//     diacritics removed, for accent-insensitive dictionary search; gloss is a short
//     modern meaning: the one or two senses STEPBible's dictionaries give the word
//     most often in the Hebrew and Greek text (null for words that never occur)
//   concordance(strongs, translation, count, refs)
//     refs = BLOB of 3 bytes per verse: book, chapter, verse (each fits a byte)
//   interlinear(book, chapter, data)
//     data = raw deflate (zlib, no header) of the chapter's words as text. Verses are
//            separated by U+001C and each verse is "<verse number>U+001D<words>"; words
//            are records separated by U+001E with fields separated by U+001F:
//            text, transliteration, gloss, Strong's id (may be empty), grammar code, flags,
//            and for a replaced word the Nestle-Aland reading it replaces (may be absent)
//             flags: 1 = not in the Nestle-Aland editions, 2 = supplied from the Septuagint,
//                    4 = restored where the Leningrad Codex is damaged,
//                    8 = not in the Textus Receptus, 16 = not in the Byzantine text,
//                    32 = the Textus Receptus or Byzantine reading where Nestle-Aland has
//                         a different word (the seventh field holds that word)
//     Source: STEPBible TAHOT and TAGNT (CC BY 4.0). TAGNT spells words as NA28 does. The
//     Greek here is every word found in the Textus Receptus or the Byzantine text, in the
//     place TAGNT gives it; where those texts read a different word from Nestle-Aland, their
//     word is shown. Hebrew section marks (פ ס) are dropped. Verse numbers follow the KJV.
//   lexicon(id, source, body)
//     a fuller dictionary entry for a Strong's number: source AS (Abbott-Smith, Greek) or
//     BDB (BDB Glosses, Hebrew); body is lines of text with the light markup described
//     in scripts/lib/lexicons.mjs (verse references, original words, glosses, sense labels)
//   verse_map(translation, book, chapter, verse, n, obook, ochapter, overse)
//     translation verses numbered differently from the KJV numbering of the interlinear;
//     n orders the KJV verses when one verse holds two. From data/overrides/versification.json
//   meta(key, value)
import { contentNumbers } from './lib/function-words.mjs';
import { groupForms, isTaBaseForm, mlStem, isBaseForm, taStem } from './lib/forms.mjs';
import { DatabaseSync } from 'node:sqlite';
import { deflateRawSync, gzipSync, inflateRawSync } from 'node:zlib';
import { textHash } from './lib/tokens.mjs';
import { makeProjector, isStop, normWord, glossHas } from './lib/project.mjs';
import { abbottSmith, bdbGlosses } from './lib/lexicons.mjs';
import { addCrossRefs } from './lib/crossrefs.mjs';
import { addIntros } from './lib/intros.mjs';
import { addParallels } from './lib/parallels.mjs';
import { carryRedLetters } from './lib/red-letters.mjs';
import { addManglishKeys } from './lib/manglish-keys.mjs';
import { keepBuildDate, previousBuild, recordDatabase } from './lib/dbfiles.mjs';
import { readFileSync, readdirSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RAW = join(ROOT, 'data', 'raw');
const OUT_DIR = join(ROOT, 'assets', 'db');
// "all" is the four-language app: the three English Bibles and the Malayalam, Tamil and Hindi.
const EDITIONS = {
  en: ['KJV', 'BSB', 'WEB', 'LSV', 'ASV'],
  ml: ['MAL', 'IRV', 'OMCV', 'KJV', 'BSB', 'LSV', 'ASV'],
  ta: ['TAM', 'KJV', 'BSB', 'LSV', 'ASV'],
  all: ['KJV', 'BSB', 'WEB', 'LSV', 'ASV', 'MAL', 'TAM', 'HIN'],
};

// Editions whose database is over GitHub's 100 MB file limit: the repository keeps it gzipped
// (assets/db/bible-<edition>.db.gz), unpacked on install and before builds (scripts/lib/unpack-db.cjs).
const PACKED = new Set(['ml']);

// USFM book code, display name, testament. Order is the Protestant canon.
const BOOKS = [
  ['GEN', 'Genesis'], ['EXO', 'Exodus'], ['LEV', 'Leviticus'], ['NUM', 'Numbers'], ['DEU', 'Deuteronomy'],
  ['JOS', 'Joshua'], ['JDG', 'Judges'], ['RUT', 'Ruth'], ['1SA', '1 Samuel'], ['2SA', '2 Samuel'],
  ['1KI', '1 Kings'], ['2KI', '2 Kings'], ['1CH', '1 Chronicles'], ['2CH', '2 Chronicles'], ['EZR', 'Ezra'],
  ['NEH', 'Nehemiah'], ['EST', 'Esther'], ['JOB', 'Job'], ['PSA', 'Psalms'], ['PRO', 'Proverbs'],
  ['ECC', 'Ecclesiastes'], ['SNG', 'Song of Songs'], ['ISA', 'Isaiah'], ['JER', 'Jeremiah'], ['LAM', 'Lamentations'],
  ['EZK', 'Ezekiel'], ['DAN', 'Daniel'], ['HOS', 'Hosea'], ['JOL', 'Joel'], ['AMO', 'Amos'],
  ['OBA', 'Obadiah'], ['JON', 'Jonah'], ['MIC', 'Micah'], ['NAM', 'Nahum'], ['HAB', 'Habakkuk'],
  ['ZEP', 'Zephaniah'], ['HAG', 'Haggai'], ['ZEC', 'Zechariah'], ['MAL', 'Malachi'],
  ['MAT', 'Matthew'], ['MRK', 'Mark'], ['LUK', 'Luke'], ['JHN', 'John'], ['ACT', 'Acts'],
  ['ROM', 'Romans'], ['1CO', '1 Corinthians'], ['2CO', '2 Corinthians'], ['GAL', 'Galatians'], ['EPH', 'Ephesians'],
  ['PHP', 'Philippians'], ['COL', 'Colossians'], ['1TH', '1 Thessalonians'], ['2TH', '2 Thessalonians'], ['1TI', '1 Timothy'],
  ['2TI', '2 Timothy'], ['TIT', 'Titus'], ['PHM', 'Philemon'], ['HEB', 'Hebrews'], ['JAS', 'James'],
  ['1PE', '1 Peter'], ['2PE', '2 Peter'], ['1JN', '1 John'], ['2JN', '2 John'], ['3JN', '3 John'],
  ['JUD', 'Jude'], ['REV', 'Revelation'],
].map(([osis, name], i) => ({ id: i + 1, osis, name, testament: i < 39 ? 'OT' : 'NT' }));

const STEP_DIR = join(RAW, 'step');
const STEP_FILES = {
  hebrew: [
    'TAHOT Gen-Deu - Translators Amalgamated Hebrew OT - STEPBible.org CC BY.txt',
    'TAHOT Jos-Est - Translators Amalgamated Hebrew OT - STEPBible.org CC BY.txt',
    'TAHOT Job-Sng - Translators Amalgamated Hebrew OT - STEPBible.org CC BY.txt',
    'TAHOT Isa-Mal - Translators Amalgamated Hebrew OT - STEPBible.org CC BY.txt',
  ],
  greek: [
    'TAGNT Mat-Jhn - Translators Amalgamated Greek NT - STEPBible.org CC-BY.txt',
    'TAGNT Act-Rev - Translators Amalgamated Greek NT - STEPBible.org CC-BY.txt',
  ],
};
// STEPBible book abbreviations in canonical order.
const STEP_BOOKS = ('Gen Exo Lev Num Deu Jos Jdg Rut 1Sa 2Sa 1Ki 2Ki 1Ch 2Ch Ezr Neh Est Job Psa Pro Ecc Sng Isa Jer Lam Ezk Dan ' +
  'Hos Jol Amo Oba Jon Mic Nam Hab Zep Hag Zec Mal Mat Mrk Luk Jhn Act Rom 1Co 2Co Gal Eph Php Col 1Th 2Th 1Ti 2Ti Tit Phm Heb ' +
  'Jas 1Pe 2Pe 1Jn 2Jn 3Jn Jud Rev').split(' ');
const FLAG_NOT_IN_NA = 1;
const FLAG_LXX = 2;
const FLAG_RESTORED = 4;
const FLAG_NOT_IN_TR = 8;
const FLAG_NOT_IN_BYZ = 16;
const FLAG_REPLACES_NA = 32;

// Dictionary glosses seen for each Strong's number, counted over every word of the
// Hebrew and Greek text, for strongs.gloss.
const senseCounts = new Map(); // "H430" -> Map(gloss -> count)

// The word's own gloss from a STEPBible dictionary entry. A word with several senses is
// written ": sense»gloss:1_sense" (the part before » only tells the senses apart, e.g.
// ": depart»to send" for שָׁלַח); a word with one is written "gloss" or "gloss»link@ref".
function entryGloss(value) {
  const v = (value || '').trim();
  if (v.startsWith(':')) return v.includes('»') ? v.split('»')[1].split(/[:@]/)[0] : '';
  return v.split(/[»@]/)[0];
}

function countSense(strongs, sense) {
  const clean = (sense || '')
    .replace(/^[:\s]+/, '')
    .replace(/[@|].*$/, '')
    .replace(/_/g, ' ')
    .replace(/(\p{L})\((\p{L}+)\)/gu, '$1$2') // "to(wards)"
    .replace(/\s+/g, ' ')
    .trim();
  // Placeholders such as "[Obj.]" or "<the>" are not meanings.
  if (!strongs || !clean || /^[\[<].*[\]>]$/.test(clean)) return;
  if (!senseCounts.has(strongs)) senseCounts.set(strongs, new Map());
  const m = senseCounts.get(strongs);
  m.set(clean, (m.get(clean) || 0) + 1);
}
// "God" or "God; gods": the commonest sense, and the next when it is common too.
function shortGloss(strongs) {
  const ranked = [...(senseCounts.get(strongs) ?? new Map()).entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) return null;
  const out = [ranked[0][0]];
  if (ranked[1] && ranked[1][1] >= ranked[0][1] * 0.15 && ranked[1][0].toLowerCase() !== out[0].toLowerCase()) out.push(ranked[1][0]);
  return out
    .join('; ')
    .replace(/\//g, ', ')
    .replace(/\s*\(?(KJV|NIV|Qere)[:=.][^)]*\)?/g, '') // translators' notes
    .replace(/[([]([^)\]]+)[)\]](?=\p{L})/gu, '$1') // "(Sea of )Chinnereth", "[Ben]jaminite"
    .replace(/\s*[([][^)\]]*[)\]]?/g, '') // "serve[someone]", "(PERSON)"
    .replace(/\s+/g, ' ')
    .split(/\s*;\s*/)
    .filter((g, i, all) => g && all.findIndex((x) => x.toLowerCase() === g.toLowerCase()) === i)
    .join('; ');
}
// Internal markers used while a verse is being assembled; none appear in the output.
const BREAK = '\x07'; // followed by an indent level digit
const NOTE = '\x06'; // wraps a note index
// The words of Jesus (\wj … \wj*): where they start and end, kept as the verse's `jesus` ranges.
const JESUS_OPEN = '\x0e';
const JESUS_CLOSE = '\x0f';
const FS = '\x1c';
const GS = '\x1d';
const RS = '\x1e';
const US = '\x1f';

// The WEB source's Strong's tags are not used: many sit on the wrong words (Genesis 1:1
// tags "In", "God" and "and" as H8064 "heavens"; no word in the WEB carries H430). The
// app looks words up in the KJV instead, and the WEB is read as plain text. The LSV's and
// the ASV's tags are made the same way and are as unreliable (John 1:1 in both tags "the"
// as G1722 "in"; the LSV's John 1:6 tags "man" as G2316 "God"), so they are not used
// either: those two get their links from the KJV and the BSB instead (PROJECTED).
const UNTAGGED = new Set(['WEB', 'LSV', 'ASV']);
// English Bibles whose words are linked by carrying the KJV's and the BSB's links over
// (scripts/lib/project.mjs), then for the words left over by scripts/align.mjs --lang lsv
// or asv (data/align/lsv, data/align/asv: confident links only, for the verse's current
// text, never on a word already linked). The KJV and the BSB are built first in every edition.
const PROJECTED = { LSV: { folder: 'lsv' }, ASV: { folder: 'asv' } };
const PROJECTION_SOURCES = ['KJV', 'BSB'];
// The words of the glosses of an original word in a verse, written as for lining up; words
// the gloss supplies in square brackets ("[is] saturation") are left out.
function glossForms(key, strongs, nt) {
  const out = new Set();
  for (const w of originalWords().get(key) ?? []) {
    if (w.strongs !== strongs) continue;
    for (const g of w.gloss.replace(/\[[^\]]*\]/g, ' ').split(/[^\p{L}'’]+/u).filter(Boolean)) out.add(normWord(g, nt));
  }
  return out;
}
// English pronouns: one the model linked to a word that is not a pronoun renders a verb
// ending or a suffix ("my" in "my shepherd"), and is dropped as the Malayalam's are.
const EN_PRONOUNS = new Set(('i me my mine myself we us our ours ourselves you your yours yourself yourselves thou thee thy thine ' +
  'thyself ye he him his himself she her hers herself it its itself they them their theirs themselves').split(' '));

const ALL_TRANSLATIONS = [
  { id: 'KJV', name: 'King James Version', dir: 'kjv', suffix: 'eng-kjv2006.usfm' },
  { id: 'WEB', name: 'World English Bible', dir: 'web', suffix: 'engwebp.usfm' },
  // The LSV writes a Psalm's title in capitals at the start of verse 1 (psalmTitlesInVerse),
  // divides poetic lines with "||" in running text (barLines), and gives alternative
  // renderings in bold double brackets, "sin [[or a sin-offering]]", which become footnotes
  // (bracketNotes) on the word before them; other double brackets, round
  // words the oldest manuscripts lack, stay in the text. It has no paragraphs but one
  // per chapter. 3 John 1:15 and Revelation 12:18 are empty verses ("-"), dropped as the
  // KJV numbering, which the LSV otherwise follows, has no such verses.
  { id: 'LSV', name: 'Literal Standard Version', dir: 'lsv', suffix: 'englsv.usfm', psalmTitlesInVerse: true, barLines: true, bracketNotes: true },
  // The ASV numbers its verses as the KJV does; the verses it leaves out are footnotes only
  // (Matthew 17:21), kept as omitted verses like the WEB's.
  { id: 'ASV', name: 'American Standard Version', dir: 'asv', suffix: 'eng-asv.usfm' },
  // Made by scripts/bsb-from-sword.mjs from CrossWire's module, whose Strong's numbers are right.
  { id: 'BSB', name: 'Berean Standard Bible', dir: 'bsb', suffix: 'bsb.usfm' },
  { id: 'MAL', name: 'സത്യവേദപുസ്തകം 1910', dir: 'mal2015', suffix: 'mal2015.usfm' },
  // The Malayalam Indian Revised Version (2017, 2019): a revision of the 1910 text. Its \toc2 is
  // an abbreviation (ഉല്പ.); its \h is the book's name.
  { id: 'IRV', name: 'ഇന്ത്യൻ റിവൈസ്ഡ് വേർഷൻ (IRV)', dir: 'malirv', suffix: 'mal.usfm', nameFrom: 'h' },
  // Biblica's Open Malayalam Contemporary Version (2020), a translation in today's Malayalam. Shown
  // changed (headings left out, words linked), so without the Biblica® trademark, as its licence asks.
  { id: 'OMCV', name: 'സ്വതന്ത്രം സമകാലിക മലയാളവിവർത്തനം', dir: 'malomcv', suffix: 'malc.usfm' },
  // The IRV's \toc2 is an abbreviation (ஆதி); its \h is the book's name (ஆதியாகமம்).
  // Tamil needs no zero-width non-joiner; the IRV has eight stray ones, one inside a word (1 John 5:3).
  { id: 'TAM', name: 'இண்டியன் ரிவைஸ்டு வெர்ஸன் (IRV)', dir: 'tam2017', suffix: 'tam2017.usfm', nameFrom: 'h', dropZwnj: true },
  // The Hindi IRV marks the Old Testament passages a verse quotes in bold italics inside the
  // text, "(भज. 2:7)"; those are the editors' references, not Scripture, and become cross
  // references (bditAsXref). Its zero-width joiners are Devanagari's own and stay.
  // Its footnotes stand before the phrase they explain, "आदि में \f…\f* वचन था": the marker
  // moves back onto the word before it (notesAfterWord), as the other Bibles have them.
  { id: 'HIN', name: 'इंडियन रिवाइज्ड वर्जन (IRV)', dir: 'hin2017', suffix: 'hin2017.usfm', bditAsXref: true, notesAfterWord: true },
];

// Paragraph level markers whose content belongs to the current verse.
const PARAGRAPH = /^\\(p|m|b|nb|q1|q2|q3|q4|pi1|pi2|mi|li1|li2|pc|pmo|pm|pr|qr|qc)\b\s*/;
// Whole lines that are headings or front matter and never verse text.
const SKIP_LINE = /^\\(id|ide|h|toc1|toc2|toc3|mt1|mt2|mt3|ms1|ms2|s1|s2|s3|r|sp|cl|is1|ip|ili|iot|io1|rem|sr|mr)\b/;

function normalizeStrongs(raw) {
  const m = /^([HG])0*(\d+)$/.exec(raw.trim());
  return m ? m[1] + m[2] : null;
}

// Turn one verse's raw USFM into tagged text.
function cleanVerse(raw) {
  // Figures (\fig caption|src=… copy=…\fig*) are illustrations, not text.
  let s = raw.replace(/\\fig\s[\s\S]*?\\fig\*/g, '');
  // The words of Jesus, marked where they start and end. Only the markers are replaced: the
  // space after "\wj" stays in the text, as before, and below moves outside the mark.
  s = s.replace(/\\\+?wj\*/g, JESUS_CLOSE).replace(/\\\+?wj(?=\s)/g, JESUS_OPEN);
  // \w word|strong="H0430"\w*  and nested  \+w ...\+w*
  s = s.replace(/\\\+?w\s+([^|\\]*?)\|([^\\]*?)\\\+?w\*/g, (_, word, attrs) => {
    const sm = /strong="([^"]+)"/.exec(attrs);
    // One number, or several joined by "+" (the BSB's phrases), the chief word first.
    const ids = sm ? sm[1].split('+').map(normalizeStrongs) : [];
    const w = word.trim();
    if (!ids.length || ids.some((n) => !n) || !w) return w;
    return `⟨${w}|${ids.join('+')}⟩`;
  });
  // \w without attributes
  s = s.replace(/\\\+?w\s+([^\\]*?)\\\+?w\*/g, '$1');
  // Remaining character markers (\add \nd \wj \tl \qs \bk ...): keep content, drop markers.
  s = s.replace(/\\\+?[a-z]+\d?\*?/g, '');
  s = s.replace(/\s+/g, ' ').replace(/\x0e\s+/g, ' \x0e').replace(/\s+\x0f/g, '\x0f ').replace(/\s+/g, ' ').trim();
  // A span with nothing in it (the marks only) is dropped.
  s = s.replace(/\x0e\x0f/g, '');
  // Tidy spaces the markup left before punctuation.
  s = s.replace(/ ([\x0e\x0f]*[,.;:!?’”)])/g, '$1');
  // Poetry and paragraph breaks become newlines, indented with em spaces.
  s = s.replace(/\s*\x07(\d)\s*/g, (_, level) => '\n' + '\u2003'.repeat(Number(level)));
  s = s.replace(/\n+/g, '\n').replace(/^\n/, '').replace(/[\n\u2003]+$/, '');
  return s;
}

// Footnote or cross reference body to plain text.
function cleanNote(body) {
  let s = body.replace(/\\fig\s[\s\S]*?\\fig\*/g, '').replace(/\\(fr|xo)\s+[^\\]*/g, '');
  s = s.replace(/\\\+?w\s+([^|\\]*?)\|[^\\]*?\\\+?w\*/g, '$1');
  s = s.replace(/\\\+?[a-z]+\d?\*?/g, '');
  return s.replace(/\s+/g, ' ').trim();
}

// Split tagged text into plain text plus the offset-encoded tag string.
function splitTags(tagged) {
  let text = '';
  const tags = [];
  const notes = [];
  let last = 0;
  let prevEnd = 0;
  for (const m of tagged.matchAll(/⟨([^|⟩]*)\|([HG]\d+(?:\+[HG]\d+)*)⟩|\x06(\d+)\x06|([\x0e\x0f])/g)) {
    text += tagged.slice(last, m.index);
    if (m[4] !== undefined) {
      // A words-of-Jesus mark: carried with the notes' positions (idx -1 opens, -2 closes).
      notes.push({ idx: m[4] === JESUS_OPEN ? -1 : -2, pos: text.length });
    } else if (m[3] !== undefined) {
      notes.push({ idx: Number(m[3]), pos: text.length });
    } else {
      const start = text.length;
      text += m[1];
      tags.push(`${start - prevEnd},${m[1].length},${m[2].replace(/[HG]/g, '')}`);
      prevEnd = text.length;
    }
    last = m.index + m[0].length;
  }
  text += tagged.slice(last);
  return { text, tags: tags.join(' '), notes };
}

function parseBook(path, nameFrom, { bditAsXref = false, bracketNotes = false, barLines = false } = {}) {
  let src = readFileSync(path, 'utf8').replace(/^﻿/, '');
  // A verse holding only "-" is a place kept for a verse the translation does not have.
  src = src.replace(/^\\v\s+\d+\s+-\s*$/gm, '');
  // "\bd [[\bd*\it or\it* a sin-offering\bd ]]\bd*" as a footnote: "\f + \ft or a sin-offering\f*".
  // Double brackets without "or" mark words missing from the oldest manuscripts (Mark 16:9-20)
  // and stay in the text, as the LSV prints them.
  if (bracketNotes) {
    src = src
      .replace(/[ \t]*\\bd \[\[\\bd\*(\\it or\\it\*[^\n]*?)\\bd \]\]\\bd\*/g, (_, body) => `\\f + \\ft ${body}\\f*`)
      .replace(/\\bd (\[\[|\]\])\\bd\*/g, '$1');
  }
  // "||" between poetic lines: a break to an indented line, as a second line of poetry is.
  if (barLines) src = src.replace(/[ \t]*\|\|[ \t]*/g, ` ${BREAK}1 `);
  // "\bdit (1 यूह. 4:9) \bdit*" as a cross reference: "\x + \xt 1 यूह. 4:9\x*".
  if (bditAsXref) src = src.replace(/[ \t]*\\bdit\s*\(?\s*([^\\]*?)\s*\)?\s*\\bdit\*/g, (_, refs) => (refs.trim() ? `\\x + \\xt ${refs.trim()}\\x*` : ''));
  // A verse whose only content is a footnote is one the translation omits. Keep the
  // note, marked with U+2205, so the app can show the gap honestly.
  src = src.replace(/^(\\v\s+\d+\s*)\\f\s+\+\s+(?:\\fr\s+[^\\\n]*)?\\ft\s+([^\n]*?)\\f\*[ \t]*$/gm,
    (_, v, note) => `${v}\u2205${note.replace(/\\\+?[a-z]+\*?/g, '').trim()}`);
  // Footnotes and cross references can span lines; lift them out into a list and
  // leave a marker where each one sat.
  const notes = []; // { kind: 'f' | 'x', text }
  src = src.replace(/\\(f|x)\s+\+?\s*([\s\S]*?)\\\1\*/g, (_, kind, body) => {
    const text = cleanNote(body);
    if (!text) return '';
    notes.push({ kind, text });
    return `${NOTE}${notes.length - 1}${NOTE}`;
  });
  // The book's name in this translation's language: \toc2 (short name), else \h; or \h
  // first when the translation's \toc2 is only an abbreviation.
  const toc2 = /^\\toc2\s+(.+?)\s*$/m.exec(src);
  const h = /^\\h\s+(.+?)\s*$/m.exec(src);
  const bookName = (nameFrom === 'h' ? h ?? toc2 : toc2 ?? h)?.[1] ?? null;
  const chapters = new Map(); // chapter -> Map(verse -> raw)
  const headings = []; // { chapter, beforeVerse, raw }
  let chapter = 0;
  let verse = null;
  let pendingBreak = null; // poetry or paragraph break waiting for the next text
  let pendingKind = ''; // 'p', 'b' or 'q' for that break
  const paras = new Map(); // "chapter:verse" -> break kind before the verse
  const joins = new Map(); // "chapter:verse" -> the verse its text is joined to (\v 17-18)
  const append = (text) => {
    if (verse === null || !text || !text.trim()) return;
    const ch = chapters.get(chapter);
    if (pendingBreak !== null && !ch.has(verse)) {
      paras.set(`${chapter}:${verse}`, pendingKind === 'q' ? `q${pendingBreak}` : pendingKind);
    }
    const prefix = pendingBreak === null ? '' : `${BREAK}${pendingBreak} `;
    pendingBreak = null;
    ch.set(verse, (ch.get(verse) || '') + ' ' + prefix + text);
  };
  for (const line of src.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const c = /^\\c\s+(\d+)/.exec(line);
    if (c) { chapter = Number(c[1]); chapters.set(chapter, new Map()); verse = null; continue; }
    if (SKIP_LINE.test(line)) continue;
    if (/^\\d\b/.test(line)) {
      const content = line.replace(/^\\d\s*/, '');
      if (verse === null) { verse = 0; append(content); }
      else headings.push({ chapter, beforeVerse: verse + 1, raw: content });
      continue;
    }
    let rest = line;
    const p = PARAGRAPH.exec(rest);
    if (p) {
      rest = rest.slice(p[0].length);
      pendingBreak = /^(q2|pi1|li1|mi|pm|pmo)$/.test(p[1]) ? 1 : /^(q3|pi2|li2)$/.test(p[1]) ? 2 : 0;
      pendingKind = /^q/.test(p[1]) ? 'q' : p[1] === 'b' ? 'b' : 'p';
    }
    // A line may hold several verses: split on \v markers. A verse may stand for several
    // ("\v 17-18", where a translation joins them into one sentence): its text is kept under
    // the first, and the others are noted as joined to it.
    const parts = rest.split(/\\v\s+(\d+)(?:-(\d+))?[a-z]?\s*/);
    append(parts[0]);
    for (let i = 1; i < parts.length; i += 3) {
      verse = Number(parts[i]);
      const last = parts[i + 1] ? Number(parts[i + 1]) : verse;
      for (let k = verse + 1; k <= last; k++) joins.set(`${chapter}:${k}`, verse);
      append(parts[i + 2]);
    }
  }
  return { chapters, headings, notes, paras, bookName, joins };
}

// Parse "Mat.17.14[17.15]#03=NKO" style references. Returns null for non-data lines.
// The KJV reference in square brackets wins because the bundled Bibles follow it.
function parseStepRef(field) {
  const m = /^([1-3A-Za-z]{3})\.(\d+)\.(\d+)([^#]*)#(\d+)=(.*)$/.exec(field);
  if (!m) return null;
  const book = STEP_BOOKS.indexOf(m[1]) + 1;
  if (book === 0) return null;
  let chapter = Number(m[2]);
  let verse = Number(m[3]);
  const kjv = /\[(\d+)\.(\d+)\]/.exec(m[4]);
  if (kjv) { chapter = Number(kjv[1]); verse = Number(kjv[2]); }
  // Word numbers such as "0501" are words inserted after word 5.
  const num = m[5].length > 2 ? Number(m[5].slice(0, 2)) + Number('0.' + m[5].slice(2)) : Number(m[5]);
  return { book, chapter, verse, order: num, type: m[6] };
}

function stepLines(files) {
  const out = [];
  for (const f of files) {
    const path = join(STEP_DIR, f);
    try { statSync(path); } catch { throw new Error(`missing data/raw/step/${f}; run npm run fetch-data first`); }
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const fields = line.split('\t');
      const ref = parseStepRef(fields[0]);
      if (ref) out.push({ ref, fields });
    }
  }
  return out;
}

function stepHebrewWords() {
  const words = [];
  for (const { ref, fields } of stepLines(STEP_FILES.hebrew)) {
    // A closing section mark is written as its own segment: "אֶחָֽד\׃\ \פ".
    const text = fields[1].replace(/\\\s*\\[פס]\s*$/, '').replace(/[\/\\]/g, '').trim();
    if (!text) continue; // Qere with no written form
    const translit = fields[2].replace(/\//g, '').trim();
    const gloss = fields[3].replace(/\//g, '').replace(/\s+/g, ' ').trim();
    const root = /\{H(\d+)/.exec(fields[4]) || /\bH(\d+)/.exec(fields[4]);
    const strongs = root && Number(root[1]) < 9000 ? 'H' + Number(root[1]) : '';
    // The root's dictionary entry: "{H7225G=רֵאשִׁית=: beginning»first:1_beginning}" (a
    // sense, then the word's general gloss) or "{H1254A=בָּרָא=to create}".
    const dict = /\{H\d+[A-Z]?=[^=}]*=([^}]*)\}/.exec(fields[11] || '');
    if (dict) countSense(strongs, entryGloss(dict[1]));
    const morph = fields[5].trim();
    let flags = 0;
    if (ref.type.startsWith('X')) flags |= FLAG_LXX;
    if (ref.type.startsWith('R')) flags |= FLAG_RESTORED;
    words.push({ ...ref, text, translit, gloss, strongs, morph, flags });
  }
  return words;
}

// Which of the three printed texts lack a word, as flags, from an editions list
// such as "NA28+NA27+Tyn+SBL+WH+Treg+TR+Byz".
function editionFlags(editions) {
  return (/NA2/.test(editions) ? 0 : FLAG_NOT_IN_NA) | (/\bTR\b/.test(editions) ? 0 : FLAG_NOT_IN_TR) | (/Byz/.test(editions) ? 0 : FLAG_NOT_IN_BYZ);
}

// The Textus Receptus or Byzantine reading recorded against a word they do not have,
// e.g. "θεὸς (T=theos) God - G2316=N-NSM-T in: TR+Byz". Alternatives are separated by ¦;
// one with both texts wins, then the Textus Receptus. A reading of several words keeps
// them in one cell, numbered by its first word that is not an article or particle.
const VARIANT = /^(.+?) \([A-Za-z]=([^)]*)\) (.*?) - (G\d+[A-Z]?=\S+(?: \+ G\d+[A-Z]?=\S+)*) in: (\S+)$/;
function traditionalReading(field) {
  const readings = (field || '').split(/\s*¦\s*/).map((p) => VARIANT.exec(p.trim())).filter((m) => m && /\bTR\b|Byz/.test(m[5]));
  const rank = (m) => (/\bTR\b/.test(m[5]) && /Byz/.test(m[5]) ? 0 : /\bTR\b/.test(m[5]) ? 1 : 2);
  const m = readings.sort((a, b) => rank(a) - rank(b))[0];
  if (!m) return null;
  const codes = m[4].split(' + ').map((c) => c.split('='));
  const [code, morph] = codes.find(([, mo]) => !/^(T-|PREP|CONJ|PRT)/.test(mo)) ?? codes[0];
  return { text: m[1].trim(), translit: m[2].trim(), gloss: m[3].trim(), strongs: 'G' + Number(code.slice(1).replace(/[A-Z]$/, '')), morph, editions: m[5] };
}

function stepGreekWords() {
  const words = [];
  let skipped = 0, replaced = 0;
  for (const { ref, fields } of stepLines(STEP_FILES.greek)) {
    const editions = fields[5];
    const raw = fields[1].replace(/[¶]|\[\[|\]\]/g, '').trim();
    const split = raw.lastIndexOf(' (');
    const text = (split > 0 ? raw.slice(0, split) : raw).trim();
    const translit = split > 0 ? raw.slice(split + 2).replace(/\)$/, '').trim() : '';
    if (!text) continue;
    const gloss = fields[2].replace(/\s+/g, ' ').trim();
    if (!/\bTR\b|Byz/.test(editions)) {
      // Not in the traditional text; show what it reads here instead, if anything.
      const t = traditionalReading(fields[6]);
      if (!t) { skipped++; continue; }
      replaced++;
      const flags = FLAG_NOT_IN_NA | FLAG_REPLACES_NA | (editionFlags(t.editions) & (FLAG_NOT_IN_TR | FLAG_NOT_IN_BYZ));
      words.push({ ...ref, text: t.text, translit: t.translit, gloss: t.gloss, strongs: t.strongs, morph: t.morph, flags, alt: `${text} (${translit}) ‘${gloss}’` });
      continue;
    }
    const sm = /G(\d+)/.exec(fields[3]);
    const strongs = sm ? 'G' + Number(sm[1]) : '';
    const morph = (fields[3].split('=')[1] || '').trim();
    // The dictionary gloss ("κύριος=lord"); the column after the editions holds links to
    // people and things ("LORD@Gen.1.1"), not meanings, so it is not used here.
    countSense(strongs, (fields[4] || '').split('=').slice(1).join('='));
    words.push({ ...ref, text, translit, gloss, strongs, morph, flags: editionFlags(editions) });
  }
  return { words, skipped, replaced };
}

function buildInterlinear(db) {
  const ins = db.prepare('INSERT INTO interlinear VALUES (?,?,?)');
  const known = new Set(db.prepare('SELECT id FROM strongs').all().map((r) => r.id));
  const hebrew = stepHebrewWords();
  const { words: greek, skipped, replaced } = stepGreekWords();
  // STEPBible extends Strong's numbering for a few words; without a dictionary entry the number is dropped.
  let unknown = 0;
  for (const w of [...hebrew, ...greek]) {
    if (w.strongs && !known.has(w.strongs)) { w.strongs = ''; unknown++; }
  }
  const byVerse = new Map();
  for (const w of [...hebrew, ...greek]) {
    const key = `${w.book}:${w.chapter}:${w.verse}`;
    if (!byVerse.has(key)) byVerse.set(key, []);
    byVerse.get(key).push(w);
  }
  const byChapter = new Map();
  for (const [key, list] of byVerse) {
    list.sort((a, b) => a.order - b.order);
    const [book, chapter, verse] = key.split(':').map(Number);
    const packed = list.map((w) => [w.text, w.translit, w.gloss, w.strongs, w.morph, String(w.flags), ...(w.alt ? [w.alt] : [])].join(US)).join(RS);
    const ck = `${book}:${chapter}`;
    if (!byChapter.has(ck)) byChapter.set(ck, []);
    byChapter.get(ck).push({ verse, packed });
  }
  // Every verse each word occurs in, and how many times it is used, from the Hebrew and
  // Greek themselves: a translation's tags miss many (the KJV tags הָיָה in 72 of its 3,133
  // verses). Stored as the concordance of 'ORIG', in KJV numbering.
  const origRefs = new Map();
  const uses = new Map();
  const keys = [...byVerse.keys()].map((k) => k.split(':').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  for (const [book, chapter, verse] of keys) {
    const seen = new Set();
    for (const w of byVerse.get(`${book}:${chapter}:${verse}`)) {
      if (!w.strongs) continue;
      uses.set(w.strongs, (uses.get(w.strongs) || 0) + 1);
      if (seen.has(w.strongs)) continue;
      seen.add(w.strongs);
      if (!origRefs.has(w.strongs)) origRefs.set(w.strongs, []);
      origRefs.get(w.strongs).push(book, chapter, verse);
    }
  }
  const insConc = db.prepare("INSERT INTO concordance VALUES (?, 'ORIG', ?, ?)");
  const setUses = db.prepare('UPDATE strongs SET uses = ? WHERE id = ?');
  let bytes = 0;
  db.exec('BEGIN');
  for (const [id, refs] of origRefs) insConc.run(id, refs.length / 3, new Uint8Array(refs));
  for (const [id, n] of uses) setUses.run(n, id);
  for (const [ck, verses] of byChapter) {
    verses.sort((a, b) => a.verse - b.verse);
    const [book, chapter] = ck.split(':').map(Number);
    const text = verses.map((v) => v.verse + GS + v.packed).join(FS);
    const blob = new Uint8Array(deflateRawSync(Buffer.from(text, 'utf8'), { level: 9 }));
    bytes += blob.length;
    ins.run(book, chapter, blob);
  }
  db.exec('COMMIT');
  return { originalConcordance: origRefs.size, hebrewWords: hebrew.length, greekWords: greek.length, greekNaOnlySkipped: skipped, greekTraditionalReadings: replaced, wordsWithoutDictionaryEntry: unknown, verses: byVerse.size, chapters: byChapter.size, compressedBytes: bytes };
}

// Lowercase and strip accents, Hebrew points and other combining marks, so that
// "logos", "lógos", "λογος" and "λόγος" all compare equal.
function plainText(text) {
  if (!text) return null;
  return text.normalize('NFD').replace(/[\u0300-\u036f\u0591-\u05c7\u05f0-\u05f4]/g, '').replace(/ς/g, 'σ').replace(/[ʼʻ'’ʾʿ]/g, '').toLowerCase().trim();
}

function loadStrongs(file, varName) {
  const src = readFileSync(join(RAW, file), 'utf8');
  const start = src.indexOf('{', src.indexOf(`var ${varName}`));
  const end = src.lastIndexOf('};');
  return JSON.parse(src.slice(start, end + 1));
}

function loadGlossOverrides() {
  try {
    const doc = JSON.parse(readFileSync(join(ROOT, 'data', 'overrides', 'glosses.json'), 'utf8'));
    return Object.fromEntries(Object.entries(doc).filter(([k]) => /^[HG]\d+$/.test(k)));
  } catch {
    return {};
  }
}

// Known faults in a source text, corrected from another public-domain copy.
// See data/overrides/text-corrections.json for what is replaced and why.
function loadCorrections() {
  try {
    return JSON.parse(readFileSync(join(ROOT, 'data', 'overrides', 'text-corrections.json'), 'utf8'));
  } catch {
    return { strip: {} };
  }
}

// Word-level links from Malayalam or Tamil words to Strong's numbers, made by
// scripts/align.mjs (data/align/mal, data/align/tam). Only confident links (c = 2) are used.
// A verse can appear in several files when it was aligned again after its text changed;
// the newest alignment made for the verse's current text is the one used.
function loadAlignments(folder) {
  const dir = join(ROOT, 'data', 'align', folder);
  const map = new Map(); // "book:chapter:verse" -> [{ ...verse, created }]
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch { return map; }
  for (const f of files) {
    let doc;
    try {
      doc = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch {
      console.error(`skipping ${f}: not readable (still being written?)`);
      continue;
    }
    for (const v of doc.verses) {
      const key = `${v.book}:${v.chapter}:${v.v}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push({ ...v, created: doc.created ?? '' });
    }
  }
  return map;
}

/** The alignment of a verse's current text: a hand-checked one, else the newest. */
function alignmentFor(alignments, key, text) {
  const hash = textHash(text);
  const matching = (alignments.get(key) ?? []).filter((a) => a.hash === hash);
  return matching.sort((a, b) => (!!b.hand - !!a.hand) || (a.created < b.created ? 1 : -1))[0];
}

/**
 * A verse's tags from its links. A Malayalam compound links to more than one word
 * (നിത്യജീവൻ to "eternal" and "life"); its links share the word's place and the tag lists
 * the numbers with "+": gap,length,number[+number…], the chief word first.
 */
// Leading words of an English phrase that belong to the grammar, not the word itself.
const LEADING_WORDS = new Set(('the a an of to in into on for from with by at as and or but nor so that which who whom whose ' +
  'my your his her its our their thy thine mine me him them us you o this these those all every not no will shall would should ' +
  'be is are was were been being have has had do does did let may might can could must ' +
  'i we he she it they then now when if because surely just even according am').split(' '));
function coreRendering(phrase) {
  const words = phrase.split(/\s+/);
  let i = 0;
  while (i < words.length - 1 && LEADING_WORDS.has(words[i].replace(/[^A-Za-z]/g, '').toLowerCase()) ) i++;
  // A possessive groups with its word: "God’s" with "God".
  return words.slice(i).join(' ').replace(/[’']s$/, '');
}

// A run of spaces in a verse (left where a source dropped a footnote marker, or in the
// source itself) becomes one space. It is done last, after the word links were matched
// to the source text, so their positions and the footnotes' are moved with the text.
function collapseSpaces(text, tags, markers) {
  if (!/ {2}/.test(text)) return { text, tags, markers };
  // kept[i]: how many characters of the new text come before old position i.
  const kept = new Array(text.length + 1);
  let out = '';
  for (let i = 0; i < text.length; i++) {
    kept[i] = out.length;
    if (text[i] === ' ' && text[i - 1] === ' ') continue;
    out += text[i];
  }
  kept[text.length] = out.length;
  let pos = 0;
  let prevEnd = 0;
  const moved = tags
    ? tags
        .split(' ')
        .map((triple) => {
          const [gap, len, ids] = triple.split(',');
          const s = pos + Number(gap);
          const e = s + Number(len);
          pos = e;
          const part = `${kept[s] - prevEnd},${kept[e] - kept[s]},${ids}`;
          prevEnd = kept[e];
          return part;
        })
        .join(' ')
    : tags;
  return { text: out, tags: moved, markers: markers.map((m) => ({ ...m, pos: kept[m.pos] })) };
}

function tagsFrom(entries) {
  const parts = [];
  let prevEnd = 0;
  for (let i = 0; i < entries.length; ) {
    const { s, e } = entries[i];
    const ids = [];
    for (; i < entries.length && entries[i].s === s && entries[i].e === e; i++) {
      const n = entries[i].id.slice(1);
      if (!ids.includes(n)) ids.push(n);
    }
    parts.push(`${s - prevEnd},${e - s},${ids.join('+')}`);
    prevEnd = e;
  }
  return parts.join(' ');
}

// Links the aligner makes systematically wrong. Hebrew writes "your", "our", "him" as a
// suffix on the noun or verb, and Hebrew and Greek verbs carry "I", "he", "they" in their
// endings, so a Malayalam pronoun such as നിന്റെ or ഞാൻ got the number of the word it
// goes with (നിന്റെ ദൈവം: both words linked to Elohim), or of a neighbour (ഞാൻ → "all" in
// Philippians 4:13). A pronoun is left unlinked unless its counterpart is a pronoun in its
// own right. The object marker אֵת (H853) is never translated, so nothing links to it.
const ML_PRONOUNS = new Set(('എന്റെ നിന്റെ അവന്റെ അവളുടെ അതിന്റെ നമ്മുടെ ഞങ്ങളുടെ നിങ്ങളുടെ അവരുടെ തന്റെ തങ്ങളുടെ ' +
  'എന്നെ നിന്നെ അവനെ അവളെ അതിനെ നമ്മെ ഞങ്ങളെ നിങ്ങളെ അവരെ അവയെ').split(' '));
// Pronoun words, for the renderings lists: a pronoun counted as the rendering of a noun or
// verb comes from a wrong link, and would show as a chip such as "നിങ്ങൾ" under "believe".
const ML_PRONOUN_WORDS = new Set([...ML_PRONOUNS, ...('ഞാൻ നീ അവൻ അവൾ അവർ നാം ഞങ്ങൾ നിങ്ങൾ അതു അവ ' +
  'എനിക്കു നിനക്കു അവന്നു അവൾക്കു അവർക്കു നമുക്കു ഞങ്ങൾക്കു നിങ്ങൾക്കു').split(' ')]);
const GREEK_PRONOUNS = new Set(['G1473', 'G3165', 'G3427', 'G3450', 'G1698', 'G1700', 'G1691', 'G2249', 'G2257', 'G2254', 'G2248',
  'G4771', 'G4675', 'G4671', 'G4571', 'G4674', 'G5210', 'G5216', 'G5213', 'G5209', 'G5212', 'G846', 'G1438', 'G3778', 'G1683', 'G4572', 'G848',
  'G1565', 'G5124', 'G5023', 'G3739']);
const HEBREW_PRONOUNS = new Set(['H589', 'H595', 'H587', 'H5168', 'H859', 'H1931', 'H1992', 'H1993', 'H2004', 'H2007', 'H1158',
  'H2088', 'H2063', 'H428']);
// The same for Tamil: possessive, object, dative and plain pronouns.
const TA_PRONOUN_WORDS = new Set(('என் என்னுடைய உன் உன்னுடைய உம்முடைய அவனுடைய அவளுடைய அவருடைய அதின் அதனுடைய ' +
  'நம்முடைய எங்கள் எங்களுடைய உங்கள் உங்களுடைய அவர்களுடைய தன் தன்னுடைய தங்கள் தங்களுடைய ' +
  'என்னை உன்னை உம்மை அவனை அவளை அவரை அதை நம்மை எங்களை உங்களை அவர்களை ' +
  'நான் நீ நீர் அவன் அவள் அவர் அவர்கள் நாம் நாங்கள் நீங்கள் அது அவை அவைகள் ' +
  'எனக்கு உனக்கு உமக்கு அவனுக்கு அவளுக்கு அவருக்கு அவர்களுக்கு நமக்கு எங்களுக்கு உங்களுக்கு').split(' '));
let misLinks = 0;
// In "നിങ്ങളുടെ ദൈവമായ യഹോവ" the aligner followed the Hebrew order (YHWH Elohim) and
// linked യഹോവ to God and ദൈവം to the LORD. യഹോവ always renders the divine name, so a
// യഹോവ linked to H430 is set to H3068, and a ദൈവ… word in the same verse linked to H3068
// is set to H430. The Tamil the same with யெகோவா and தேவ….
let lordGodFixes = 0;
function fixLordGod(entries, lang) {
  const setId = (i, id) => {
    entries[i].id = id;
    lordGodFixes++;
  };
  const crossedLord = entries.findIndex((e) => e.id === 'H430' && e.word.startsWith(lang.lord));
  if (crossedLord < 0) return;
  setId(crossedLord, 'H3068');
  const crossedGod = entries.findIndex((e) => e.id === 'H3068' && e.word.startsWith(lang.god));
  if (crossedGod >= 0) setId(crossedGod, 'H430');
}
function misLinked(span, text, lang) {
  const word = text.slice(span.s, span.e);
  const wrong = span.n === 'H853' || (lang.pronouns.has(word) && !HEBREW_PRONOUNS.has(span.n) && !GREEK_PRONOUNS.has(span.n));
  if (wrong) misLinks++;
  return wrong;
}

// The aligner sometimes slips by one word, so a word gets its neighbour's number:
// സകലത്തിന്നും ("all") linked to "be strong" in Philippians 4:13. A word linked to a number
// it renders at most twice in the whole Bible, while another Hebrew or Greek word of the
// same verse is its usual match (ten times or more, by the word's first four letters), is
// moved to that word, unless another Malayalam word already renders that one well (as
// എണ്ണ does "oil" beside അഭിഷേകം in Psalm 23:5). A compound that contains a usual
// rendering of its number keeps it (പൊന്മണി, "golden bell", stays with "bell" rather than
// moving to "gold"). Hand-checked verses are left as they are.
let shiftFixes = 0;
// The Hebrew and Greek words of each verse (KJV numbering), in order: [{ gloss, strongs }].
let originalCache = null;
function originalWords() {
  if (originalCache) return originalCache;
  const byVerse = new Map();
  for (const w of [...stepHebrewWords(), ...stepGreekWords().words]) {
    const key = `${w.book}:${w.chapter}:${w.verse}`;
    if (!byVerse.has(key)) byVerse.set(key, []);
    byVerse.get(key).push(w);
  }
  originalCache = new Map([...byVerse].map(([key, list]) => [key, list.sort((a, b) => a.order - b.order).map((w) => ({ gloss: w.gloss, strongs: w.strongs }))]));
  return originalCache;
}
function originalNumbers() {
  const map = new Map(); // "book:chapter:verse" (KJV numbering) -> Set of Strong's numbers
  for (const [key, words] of originalWords()) map.set(key, new Set(words.map((w) => w.strongs).filter(Boolean)));
  return map;
}
function relinkShifted(pending, verseMap) {
  const originals = originalNumbers();
  const stem = (w) => [...w].slice(0, 4).join('');
  const counts = new Map();
  for (const p of pending) for (const e of p.entries) counts.set(`${stem(e.word)}|${e.id}`, (counts.get(`${stem(e.word)}|${e.id}`) || 0) + 1);
  const count = (word, id) => counts.get(`${stem(word)}|${id}`) || 0;
  // Each number's usual renderings, by their first three letters (three uses or more).
  const short = (w) => [...w].slice(0, 3).join('');
  const shortCounts = new Map();
  for (const p of pending) for (const e of p.entries) if ([...e.word].length >= 3) shortCounts.set(`${short(e.word)}|${e.id}`, (shortCounts.get(`${short(e.word)}|${e.id}`) || 0) + 1);
  const usual = new Map();
  for (const [k, n] of shortCounts) {
    if (n < 3) continue;
    const [st, id] = k.split('|');
    if (!usual.has(id)) usual.set(id, []);
    usual.get(id).push(st);
  }
  const containsUsual = (word, id) => (usual.get(id) ?? []).some((st) => word.includes(st));
  for (const p of pending) {
    if (!p.aligned || p.hand) continue;
    const key = `${p.book}:${p.chapter}:${p.verse}`;
    const ids = new Set([key, verseMap[key] ?? []].flat().flatMap((k) => [...(originals.get(k) ?? [])]));
    let changed = false;
    p.entries.forEach((e, i) => {
      if (count(e.word, e.id) > 2 || containsUsual(e.word, e.id)) return;
      const claimed = (id) => p.entries.some((o, j) => j !== i && o.id === id && count(o.word, id) > 2);
      let best = null;
      for (const id of ids) if (id !== e.id && count(e.word, id) >= 10 && !claimed(id) && (!best || count(e.word, id) > count(e.word, best))) best = id;
      if (!best) return;
      e.id = best;
      changed = true;
      shiftFixes++;
    });
    if (changed) p.tags = tagsFrom(p.entries);
  }
}

// Verses numbered differently from the KJV, from data/overrides/versification.json.
function loadVerseMap() {
  try {
    const doc = JSON.parse(readFileSync(join(ROOT, 'data', 'overrides', 'versification.json'), 'utf8'));
    return Object.fromEntries(Object.entries(doc).filter(([k]) => /^[A-Z]{3,5}$/.test(k)));
  } catch {
    return {};
  }
}

function buildEdition(edition) {
  const TRANSLATIONS = EDITIONS[edition].map((id) => ALL_TRANSLATIONS.find((t) => t.id === id));
  const OUT = join(OUT_DIR, `bible-${edition}.db`);
  for (const t of TRANSLATIONS) {
    try { statSync(join(RAW, t.dir)); } catch { throw new Error(`missing data/raw/${t.dir}; run npm run fetch-data first`); }
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const previous = previousBuild(OUT, ROOT, edition);
  rmSync(OUT, { force: true });
  const db = new DatabaseSync(OUT);
  db.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA page_size = 4096;
    CREATE TABLE books(id INTEGER PRIMARY KEY, osis TEXT NOT NULL, name TEXT NOT NULL, testament TEXT NOT NULL, chapters INTEGER NOT NULL);
    CREATE TABLE book_names(translation TEXT NOT NULL, book INTEGER NOT NULL, name TEXT NOT NULL, PRIMARY KEY(translation, book)) WITHOUT ROWID;
    CREATE TABLE verses(translation TEXT NOT NULL, book INTEGER NOT NULL, chapter INTEGER NOT NULL, verse INTEGER NOT NULL,
                        text TEXT NOT NULL, tags TEXT NOT NULL, omitted INTEGER NOT NULL DEFAULT 0, para TEXT NOT NULL DEFAULT '',
                        jesus TEXT NOT NULL DEFAULT '',
                        PRIMARY KEY(translation, book, chapter, verse)) WITHOUT ROWID;
    CREATE TABLE headings(translation TEXT NOT NULL, book INTEGER NOT NULL, chapter INTEGER NOT NULL, before_verse INTEGER NOT NULL,
                        text TEXT NOT NULL, PRIMARY KEY(translation, book, chapter, before_verse)) WITHOUT ROWID;
    CREATE TABLE notes(translation TEXT NOT NULL, book INTEGER NOT NULL, chapter INTEGER NOT NULL, verse INTEGER NOT NULL,
                        n INTEGER NOT NULL, pos INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
                        PRIMARY KEY(translation, book, chapter, verse, n)) WITHOUT ROWID;
    CREATE TABLE renderings(strongs TEXT NOT NULL, translation TEXT NOT NULL, word TEXT NOT NULL, count INTEGER NOT NULL,
                        refs BLOB NOT NULL, PRIMARY KEY(strongs, translation, word)) WITHOUT ROWID;
    CREATE TABLE strongs(id TEXT PRIMARY KEY, lemma TEXT, translit TEXT, pron TEXT, derivation TEXT, definition TEXT, kjv_usage TEXT,
                        lemma_plain TEXT, translit_plain TEXT, gloss TEXT, uses INTEGER) WITHOUT ROWID;
    CREATE INDEX strongs_translit ON strongs(translit_plain);
    CREATE TABLE concordance(strongs TEXT NOT NULL, translation TEXT NOT NULL, count INTEGER NOT NULL, refs BLOB NOT NULL,
                        PRIMARY KEY(strongs, translation)) WITHOUT ROWID;
    CREATE TABLE interlinear(book INTEGER NOT NULL, chapter INTEGER NOT NULL, data BLOB NOT NULL,
                        PRIMARY KEY(book, chapter)) WITHOUT ROWID;
    CREATE TABLE lexicon(id TEXT PRIMARY KEY, source TEXT NOT NULL, body TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE verse_map(translation TEXT NOT NULL, book INTEGER NOT NULL, chapter INTEGER NOT NULL, verse INTEGER NOT NULL,
                        n INTEGER NOT NULL, obook INTEGER NOT NULL, ochapter INTEGER NOT NULL, overse INTEGER NOT NULL,
                        PRIMARY KEY(translation, book, chapter, verse, n)) WITHOUT ROWID;
    CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
  `);

  const insVerse = db.prepare('INSERT INTO verses VALUES (?,?,?,?,?,?,?,?,?)');
  const insHeading = db.prepare('INSERT OR REPLACE INTO headings VALUES (?,?,?,?,?)');
  const insNote = db.prepare('INSERT INTO notes VALUES (?,?,?,?,?,?,?,?)');
  const insRendering = db.prepare('INSERT INTO renderings VALUES (?,?,?,?,?)');
  const insBook = db.prepare('INSERT INTO books VALUES (?,?,?,?,?)');
  const insBookName = db.prepare('INSERT INTO book_names VALUES (?,?,?)');
  const insStrongs = db.prepare('INSERT INTO strongs VALUES (?,?,?,?,?,?,?,?,?,NULL,NULL)');
  const insConc = db.prepare('INSERT INTO concordance VALUES (?,?,?,?)');
  const insMeta = db.prepare('INSERT INTO meta VALUES (?,?)');

  const chapterCounts = new Map();
  const stats = {};
  // The Bibles whose words are linked by scripts/align.mjs, and how each language's links
  // are checked and grouped.
  const LINKED = {
    MAL: { folder: 'mal', pronouns: ML_PRONOUN_WORDS, lord: 'യഹോവ', god: 'ദൈവ', stem: mlStem, isBase: isBaseForm },
    IRV: { folder: 'irv', pronouns: ML_PRONOUN_WORDS, lord: 'യഹോവ', god: 'ദൈവ', stem: mlStem, isBase: isBaseForm },
    OMCV: { folder: 'omcv', pronouns: ML_PRONOUN_WORDS, lord: 'യഹോവ', god: 'ദൈവ', stem: mlStem, isBase: isBaseForm },
    TAM: { folder: 'tam', pronouns: TA_PRONOUN_WORDS, lord: 'யெகோவா', god: 'தேவ', stem: taStem, isBase: isTaBaseForm },
  };
  const corrections = loadCorrections();
  const projectionSources = new Map(); // "book:chapter:verse" -> [{ id, text, tags }] of the KJV and the BSB
  let projector = null;
  for (const t of TRANSLATIONS) {
    const files = readdirSync(join(RAW, t.dir));
    const conc = new Map(); // strongs -> array of [b,c,v]
    const rend = new Map(); // strongs -> Map(lowercased word -> { forms: Map(display -> n), refs: [], lastKey })
    let verses = 0, tagCount = 0, omitted = 0, noteCount = 0, alignedVerses = 0, jesusVerses = 0;
    const linked = LINKED[t.id];
    const projected = PROJECTED[t.id];
    const alignments = linked || projected ? loadAlignments((linked ?? projected).folder) : new Map();
    if (projected && !projector) {
      for (const id of PROJECTION_SOURCES) if (!TRANSLATIONS.some((x) => x.id === id) || TRANSLATIONS.findIndex((x) => x.id === id) > TRANSLATIONS.indexOf(t)) throw new Error(`${t.id} needs the ${id} built before it`);
      projector = makeProjector(projectionSources, originalWords());
    }
    let projectedLinks = 0, modelLinks = 0;
    misLinks = 0;
    lordGodFixes = 0;
    shiftFixes = 0;
    const pending = []; // verses read, written once the whole translation is read
    db.exec('BEGIN');
    for (const book of BOOKS) {
      const file = files.find((f) => f.endsWith(book.osis + t.suffix));
      if (!file) throw new Error(`${t.id}: no file for ${book.osis}`);
      const { chapters, headings, notes, paras, bookName, joins } = parseBook(join(RAW, t.dir, file), t.nameFrom, t);
      // A line after a chapter's last verse (the ASV's "For the Chief Musician" after
      // Habakkuk 3:19) would be a heading before a verse that does not exist: it ends the verse.
      for (let i = headings.length - 1; i >= 0; i--) {
        const h = headings[i];
        const vmap = chapters.get(h.chapter);
        if (vmap.has(h.beforeVerse) || !vmap.has(h.beforeVerse - 1)) continue;
        vmap.set(h.beforeVerse - 1, `${vmap.get(h.beforeVerse - 1)} ${BREAK}0 ${h.raw}`);
        headings.splice(i, 1);
      }
      // A Psalm's title at the start of verse 1, in capitals and ending with a full stop,
      // colon, question or exclamation mark (LSV: "A PSALM OF DAVID. YHWH [is] my shepherd"),
      // becomes verse 0 as in the other Bibles. Words with a small letter end the title.
      if (t.psalmTitlesInVerse && book.osis === 'PSA') {
        for (const [ch, vmap] of chapters) {
          const raw = vmap.get(1);
          if (raw === undefined || vmap.has(0)) continue;
          // The LSV is read untagged, so its word markup can go; the chapter's paragraph break goes too.
          const plain = raw.replace(/\\\+?w\s+([^|\\]*?)\|[^\\]*?\\\+?w\*/g, '$1').replace(/^\s*\x07\d\s*/, '').trim();
          const m = /^((?:[^\p{Ll}\s]+\s+)*[^\p{Ll}\s]*[.:;?!][”’]?)\s+(?=\S)/u.exec(plain);
          if (!m || /\\|\x07|\x06/.test(m[1])) continue;
          vmap.set(0, m[1]);
          vmap.set(1, plain.slice(m[0].length));
          paras.delete(`${ch}:0`);
        }
      }
      // A verse of lines divided by "||" is poetry and stands on its own, as \q lines do.
      if (t.barLines) {
        for (const [ch, vmap] of chapters) for (const [v, raw] of vmap) if (v > 0 && raw.includes(`${BREAK}1`)) paras.set(`${ch}:${v}`, 'q0');
      }
      // Replace chapters the source gets wrong, and strip stray text it contains.
      for (const [ch, versesById] of Object.entries(corrections[t.id]?.[book.id] ?? {})) {
        chapters.set(Number(ch), new Map(Object.entries(versesById).map(([v, text]) => [Number(v), text])));
        for (const k of [...paras.keys()]) if (k.startsWith(`${ch}:`)) paras.delete(k);
      }
      for (const [ref, pairs] of Object.entries(corrections.replace?.[t.id] ?? {})) {
        const [b, ch, v] = ref.split(':').map(Number);
        const raw = b === book.id ? chapters.get(ch)?.get(v) : undefined;
        if (raw === undefined) continue;
        let fixed = raw;
        for (const [from, to] of pairs) {
          if (!fixed.includes(from)) throw new Error(`text-corrections: "${from}" not found in ${t.id} ${ref}`);
          fixed = fixed.replace(from, to);
        }
        chapters.get(ch).set(v, fixed);
      }
      for (const [ref, junk] of Object.entries(corrections.strip?.[t.id] ?? {})) {
        const [b, ch, v] = ref.split(':').map(Number);
        const raw = b === book.id ? chapters.get(ch)?.get(v) : undefined;
        if (raw !== undefined) chapters.get(ch).set(v, raw.replace(junk, ''));
      }
      if (t.dropZwnj) for (const vmap of chapters.values()) for (const [v, raw] of vmap) vmap.set(v, raw.replace(/\u200c/g, ''));
      // Hindi typing slips in the source: a joiner that is not after a virama (कप्ता\u200dन),
      // and a nukta typed after the vowel sign instead of before it (पडे\u093c for पड़े).
      if (t.id === 'HIN') {
        for (const vmap of chapters.values()) {
          for (const [v, raw] of vmap) {
            vmap.set(v, raw.replace(/(?<!\u094d)[\u200c\u200d]/g, '').replace(/([\u093e-\u094c])\u093c/g, '\u093c$1'));
          }
        }
      }
      const shownName = corrections.bookNames?.[t.id]?.[book.id] ?? bookName;
      if (shownName) insBookName.run(t.id, book.id, shownName);
      for (const h of headings) {
        const text = splitTags(cleanVerse(h.raw)).text;
        if (text) insHeading.run(t.id, book.id, h.chapter, h.beforeVerse, text);
      }
      // A verse joined to the one before it ("\v 17-18") is written as such: omitted = 2,
      // its text the number of the verse that holds it.
      for (const [key, into] of joins) {
        const [chapter, verse] = key.split(':').map(Number);
        if (chapters.get(chapter)?.has(verse)) continue;
        insVerse.run(t.id, book.id, chapter, verse, String(into), '', 2, '', '');
        omitted++;
      }
      const nChapters = Math.max(...chapters.keys());
      chapterCounts.set(book.id, Math.max(chapterCounts.get(book.id) || 0, nChapters));
      for (const [chapter, vmap] of chapters) {
        for (const [verse, raw] of [...vmap.entries()].sort((a, b) => a[0] - b[0])) {
          const tagged = cleanVerse(raw);
          if (!tagged) continue;
          if (tagged.startsWith('\u2205')) {
            insVerse.run(t.id, book.id, chapter, verse, tagged.slice(1).trim().replace(/[\x0e\x0f]/g, ''), '', 1, paras.get(`${chapter}:${verse}`) || '', '');
            omitted++;
            continue;
          }
          const split = splitTags(tagged);
          let { text, notes: markers } = split;
          // Spaces are made single before the links are made, so the text they are made for
          // (and the aligner saw) is the text written.
          if (projected) ({ text, markers } = collapseSpaces(text, '', markers));
          let tags = UNTAGGED.has(t.id) ? '' : split.tags;
          // Tagged words: the source's own tags, or for Malayalam and Tamil the aligned links.
          // A word with several numbers counts in the concordance of each; it is listed as a
          // rendering of its chief word only when that is its one word of meaning ("Father's"
          // under πατήρ, but "Israelites" under neither son nor Israel).
          let entries = UNTAGGED.has(t.id)
            ? []
            : [...tagged.matchAll(/⟨([^|⟩]*)\|([HG]\d+(?:\+[HG]\d+)*)⟩/g)].flatMap((m) => {
                const ids = m[2].split('+');
                const rendering = ids.length === 1 || contentNumbers(ids).length === 1;
                return ids.map((id, k) => ({ word: m[1].trim(), id, concordanceOnly: k > 0 || !rendering }));
              });
          let aligned = false;
          let hand = false;
          if (linked) {
            const al = alignmentFor(alignments, `${book.id}:${chapter}:${verse}`, text);
            if (al) {
              const prefix = book.id <= 39 ? 'H' : 'G';
              const spans = al.spans
                .filter((x) => x.c >= 2 && x.n.startsWith(prefix) && !misLinked(x, text, linked))
                .sort((a, b) => a.s - b.s);
              aligned = true;
              hand = !!al.hand;
              let prev = null;
              entries = [];
              for (const sp of spans) {
                // A second link on the same word is a compound's; any other overlap is dropped.
                const sameWord = prev && sp.s === prev.s && sp.e === prev.e;
                if ((prev && sp.s < prev.e && !sameWord) || sp.e > text.length) continue;
                entries.push({ word: text.slice(sp.s, sp.e), id: sp.n, s: sp.s, e: sp.e });
                prev = sp;
              }
              fixLordGod(entries, linked);
              tags = tagsFrom(entries);
              alignedVerses++;
            }
          }
          if (projected) {
            const key = `${book.id}:${chapter}:${verse}`;
            entries = projector.project(key, text).spans.map((sp) => ({ word: text.slice(sp.s, sp.e), id: sp.n, s: sp.s, e: sp.e }));
            projectedLinks += entries.length;
            const al = alignmentFor(alignments, key, text);
            const prefix = book.id <= 39 ? 'H' : 'G';
            // A model link may not render an original word more often than the verse has it
            // ("may" and "continuous" both to αἰώνιον; "of" to θεοῦ beside "God"): words
            // side by side count as one, and the projected links are counted first.
            const inVerse = new Map();
            for (const w of originalWords().get(key) ?? []) inVerse.set(w.strongs, (inVerse.get(w.strongs) || 0) + 1);
            const renders = (id, s, e) => entries.filter((x) => x.id === id && !(x.e < s && /^[ -]$/.test(text.slice(x.e, s))) && !(x.s > e && /^[ -]$/.test(text.slice(e, x.s)))).length;
            // Words of meaning are taken before little words.
            const little = (sp) => (isStop(normWord(text.slice(sp.s, sp.e), prefix === 'G')) ? 1 : 0);
            for (const sp of (al?.spans ?? []).slice().sort((a, b) => little(a) - little(b) || a.s - b.s)) {
              const word = text.slice(sp.s, sp.e);
              if (sp.c < 2 || !sp.n.startsWith(prefix) || sp.n === 'H853' || sp.e > text.length || /[[\]]/.test(word)) continue;
              if (EN_PRONOUNS.has(word.toLowerCase()) && !HEBREW_PRONOUNS.has(sp.n) && !GREEK_PRONOUNS.has(sp.n)) continue;
              if (entries.some((e) => e.s < sp.e && e.e > sp.s)) continue;
              if (little(sp)) {
                // A little word takes a number only when the word's gloss has it ("with" for
                // עִמָּדִי "[are] with me", "of" for τοῦ "of the"; not "A" for οὐ "nothing"),
                // and never beside a word already linked to it ("of" in "of God").
                if (!glossHas(glossForms(key, sp.n, prefix === 'G'), normWord(word, prefix === 'G'))) continue;
                if (entries.filter((x) => x.id === sp.n).length >= (inVerse.get(sp.n) ?? 0)) continue;
              }
              if (renders(sp.n, sp.s, sp.e) >= (inVerse.get(sp.n) ?? 0)) continue;
              entries.push({ word, id: sp.n, s: sp.s, e: sp.e });
              modelLinks++;
            }
            entries.sort((a, b) => a.s - b.s);
            tags = tagsFrom(entries);
          }
          if (PROJECTION_SOURCES.includes(t.id)) {
            const key = `${book.id}:${chapter}:${verse}`;
            if (!projectionSources.has(key)) projectionSources.set(key, []);
            projectionSources.get(key).push({ id: t.id, text, tags });
          }
          pending.push({ book: book.id, chapter, verse, text, tags, aligned, hand, entries, markers, notes, para: paras.get(`${chapter}:${verse}`) || '' });
        }
      }
    }
    // Every verse is read before any is written, so the links can be checked against the
    // whole Bible.
    if (linked && alignedVerses) relinkShifted(pending, loadVerseMap()[t.id] ?? {});
    for (const row of pending) {
      const { book: bookId, chapter, verse, entries, notes, para } = row;
      const { text, tags, markers: allMarkers } = collapseSpaces(row.text, row.tags, row.markers);
      // The words of Jesus as "start,end start,end" offsets into the text; the notes are the rest.
      const jesus = [];
      for (const mk of allMarkers) {
        if (mk.idx === -1) jesus.push([mk.pos, text.length]);
        else if (mk.idx === -2 && jesus.length) jesus[jesus.length - 1][1] = mk.pos;
      }
      const markers = allMarkers.filter((mk) => mk.idx >= 0);
      if (t.notesAfterWord) for (const mk of markers) if (mk.pos > 0 && text[mk.pos - 1] === ' ' && mk.pos < text.length && text[mk.pos] !== ' ') mk.pos--;
      const jesusRanges = jesus.filter(([a, b]) => b > a).map(([a, b]) => `${a},${b}`).join(' ');
      if (jesusRanges) jesusVerses++;
      insVerse.run(t.id, bookId, chapter, verse, text, tags, 0, para, jesusRanges);
      verses++;
      markers.forEach((mk, n) => {
        const note = notes[mk.idx];
        insNote.run(t.id, bookId, chapter, verse, n, mk.pos, note.kind, note.text);
        noteCount++;
      });
      const seen = new Set();
      const verseKey = `${bookId}:${chapter}:${verse}`;
      for (const m of entries) {
        tagCount++;
        // The BSB tags whole phrases ("your God", "of the LORD"); its renderings are
        // grouped without the leading little words, so the chips read "God", "LORD".
        const word = t.id === 'BSB' ? coreRendering(m.word) : m.word;
        const lower = word.toLowerCase();
        const strayPronoun = !!linked && linked.pronouns.has(word) && !HEBREW_PRONOUNS.has(m.id) && !GREEK_PRONOUNS.has(m.id);
        if (strayPronoun || m.concordanceOnly) {
          if (!seen.has(m.id)) { seen.add(m.id); if (!conc.has(m.id)) conc.set(m.id, []); conc.get(m.id).push(bookId, chapter, verse); }
          continue;
        }
        if (!rend.has(m.id)) rend.set(m.id, new Map());
        const byWord = rend.get(m.id);
        if (!byWord.has(lower)) byWord.set(lower, { forms: new Map(), refs: [], lastKey: '' });
        const entry = byWord.get(lower);
        entry.forms.set(word, (entry.forms.get(word) || 0) + 1);
        if (entry.lastKey !== verseKey) { entry.refs.push(bookId, chapter, verse); entry.lastKey = verseKey; }
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        if (!conc.has(m.id)) conc.set(m.id, []);
        conc.get(m.id).push(bookId, chapter, verse);
      }
    }
    for (const [strongs, refs] of conc) {
      insConc.run(strongs, t.id, refs.length / 3, new Uint8Array(refs));
    }
    let renderingRows = 0;
    for (const [strongs, byWord] of rend) {
      // Display the most frequent spelling (keeps LORD rather than lord).
      let entries = [...byWord.values()].map((entry) => ({
        display: [...entry.forms.entries()].sort((a, b) => b[1] - a[1])[0][0],
        refs: entry.refs,
      }));
      if (linked) entries = groupForms(entries, linked.stem, linked.isBase);
      for (const entry of entries) {
        insRendering.run(strongs, t.id, entry.display, entry.refs.length / 3, new Uint8Array(entry.refs));
        renderingRows++;
      }
    }
    db.exec('COMMIT');
    stats[t.id] = { verses, omittedVerses: omitted, ...(linked ? { alignedVerses, misLinksDropped: misLinks, lordGodFixes, shiftFixes } : {}), ...(projected ? { projectedLinks, modelLinks } : {}), tags: tagCount, strongsNumbers: conc.size, notes: noteCount, wordsOfJesusVerses: jesusVerses, renderings: renderingRows };
  }

  db.exec('BEGIN');
  for (const b of BOOKS) insBook.run(b.id, b.osis, b.name, b.testament, chapterCounts.get(b.id));
  const heb = loadStrongs('strongs-hebrew.js', 'strongsHebrewDictionary');
  const grk = loadStrongs('strongs-greek.js', 'strongsGreekDictionary');
  let nStrongs = 0;
  for (const dict of [heb, grk]) {
    for (const [id, e] of Object.entries(dict)) {
      const translit = e.xlit ?? e.translit ?? null;
      // 287 Greek entries cite Hebrew words with leading zeros (H0948); the ids have none.
      const cite = (text) => (text ?? '').trim().replace(/\b([HG])0+(\d)/g, '$1$2') || null;
      insStrongs.run(id, e.lemma ?? null, translit, e.pron ?? null,
        cite(e.derivation), cite(e.strongs_def), cite(e.kjv_def),
        plainText(e.lemma), plainText(translit));
      nStrongs++;
    }
  }
  // Fuller dictionary entries: Abbott-Smith for the Greek, BDB Glosses for the Hebrew.
  const insLex = db.prepare('INSERT INTO lexicon VALUES (?,?,?)');
  const lexicons = [
    ['AS', abbottSmith(join(RAW, 'abbott-smith.tei.xml'))],
    ['BDB', bdbGlosses(join(RAW, 'bdbglosses', 'modules', 'lexdict', 'zld', 'bdbglosses_strongs', 'bdbglosses_strongs'))],
  ];
  for (const [source, entries] of lexicons) {
    if (!entries.size) throw new Error(`lexicon ${source} missing: run npm run fetch-data`);
    for (const [id, body] of entries) insLex.run(id, source, body);
    stats[`lexicon${source}`] = entries.size;
  }
  const insMap = db.prepare('INSERT INTO verse_map VALUES (?,?,?,?,?,?,?,?)');
  let mapped = 0;
  for (const [id, entries] of Object.entries(loadVerseMap())) {
    if (!TRANSLATIONS.some((t) => t.id === id)) continue;
    for (const [from, to] of Object.entries(entries)) {
      const [b, c, v] = from.split(':').map(Number);
      [to].flat().forEach((ref, n) => insMap.run(id, b, c, v, n, ...ref.split(':').map(Number)));
      mapped++;
    }
  }
  stats.verseMap = mapped;
  insMeta.run('schema', '11');
  insMeta.run('edition', edition);
  insMeta.run('built', new Date().toISOString().slice(0, 10));
  insMeta.run('translations', JSON.stringify(TRANSLATIONS.map(({ id, name }) => ({ id, name }))));
  const SOURCES = {
    KJV: 'eBible.org eng-kjv2006, public domain',
    WEB: 'eBible.org engwebp, public domain',
    LSV: 'eBible.org englsv, The Holy Bible in English, Literal Standard Version, copyright © 2020 Covenant Press, CC BY-SA 4.0',
    ASV: 'eBible.org eng-asv, American Standard Version (1901), public domain',
    BSB: 'CrossWire BSB module 2.0, Berean Standard Bible, BSB Publishing, CC0 / public domain',
    MAL: 'eBible.org mal2015, Malayalam Sathyavedapusthakam 1910 in contemporary orthography, Free Bible Foundation 2015, CC BY-SA 4.0',
    IRV: 'eBible.org mal, Malayalam Indian Revised Version, Bridge Connectivity Solutions 2017, 2019, CC BY-SA 4.0',
    OMCV: 'eBible.org malc, Open Malayalam Contemporary Version, Biblica, Inc. 1997, 2005, 2017, 2020, CC BY-SA 4.0',
    TAM: 'eBible.org tam2017, Tamil Indian Revised Version, Bridge Connectivity Solutions 2017, 2019, CC BY-SA 4.0',
    HIN: 'eBible.org hin2017, Hindi Indian Revised Version, Bridge Connectivity Solutions 2017, 2018, 2019, CC BY-SA 4.0',
  };
  insMeta.run('sources', JSON.stringify({
    ...Object.fromEntries(TRANSLATIONS.map((t) => [t.id, SOURCES[t.id]])),
    strongs: 'Open Scriptures strongs (CC BY-SA)',
    interlinear: 'STEPBible TAHOT and TAGNT, Tyndale House Cambridge (CC BY 4.0)',
    lexicon: "Abbott-Smith, Manual Greek Lexicon of the NT (public domain, TEI by translatable-exegetical-tools); BDB Glosses (CrossWire, from Open Scriptures' Hebrew Lexicon, public domain)",
  }));
  db.exec('COMMIT');
  const interlinear = buildInterlinear(db);
  const setGloss = db.prepare('UPDATE strongs SET gloss = ? WHERE id = ?');
  let glosses = 0;
  db.exec('BEGIN');
  for (const id of senseCounts.keys()) {
    const g = shortGloss(id);
    if (g && setGloss.run(g, id).changes) glosses++;
  }
  // Words the Hebrew and Greek text never uses under their own number (often forms that
  // Strong's numbered separately, such as ἐστί, "of G1510") take the gloss of the word
  // their derivation names first.
  let inherited = 0;
  for (const row of db.prepare('SELECT id, derivation FROM strongs WHERE gloss IS NULL AND derivation IS NOT NULL').all()) {
    const m = /\b([HG])0*(\d{1,4})\b/.exec(row.derivation);
    const parent = m && db.prepare('SELECT gloss FROM strongs WHERE id = ?').get(m[1] + m[2]);
    if (parent?.gloss && setGloss.run(parent.gloss, row.id).changes) inherited++;
  }
  // Hand corrections: data/overrides/glosses.json.
  let overridden = 0;
  for (const [id, g] of Object.entries(loadGlossOverrides())) if (setGloss.run(g, id).changes) overridden++;
  db.exec('COMMIT');
  stats.glosses = { fromText: glosses, inherited, overridden };
  // Sanity check: interlinear verses should line up with the KJV's verse numbering.
  const kjv = new Set(db.prepare("SELECT book || ':' || chapter || ':' || verse k FROM verses WHERE translation = 'KJV' AND omitted = 0").all().map((r) => r.k));
  const have = new Set();
  for (const row of db.prepare('SELECT book, chapter, data FROM interlinear').all()) {
    const text = inflateRawSync(Buffer.from(row.data)).toString('utf8');
    for (const v of text.split(FS)) have.add(`${row.book}:${row.chapter}:${v.split(GS)[0]}`);
  }
  let unmatched = 0, missing = 0;
  for (const k of have) if (!kjv.has(k)) unmatched++;
  for (const k of kjv) if (!have.has(k)) missing++;
  stats.interlinear = { ...interlinear, versesNotInKjv: unmatched, kjvVersesWithoutOriginal: missing };
  stats.crossrefs = addCrossRefs(db, RAW);
  stats.parallels = addParallels(db, RAW);
  stats.redLetters = carryRedLetters(db, ROOT);
  stats.manglishKeys = addManglishKeys(db);
  stats.intros = addIntros(db, ROOT, edition);
  keepBuildDate(db, previous);
  db.exec('VACUUM');
  db.close();

  recordDatabase(ROOT, edition, OUT);
  // Too large for one file in the repository: kept compressed beside it (scripts/lib/unpack-db.cjs).
  if (PACKED.has(edition)) {
    writeFileSync(`${OUT}.gz`, gzipSync(readFileSync(OUT), { level: 9 }));
    const { atime, mtime } = statSync(`${OUT}.gz`);
    utimesSync(OUT, atime, mtime);
    stats.packedBytes = statSync(`${OUT}.gz`).size;
  }
  console.log(JSON.stringify({ edition, ...stats, strongsEntries: nStrongs, bytes: statSync(OUT).size }, null, 2));
}

function main() {
  const wanted = process.argv.slice(2).filter((a) => EDITIONS[a]);
  for (const edition of wanted.length ? wanted : Object.keys(EDITIONS)) buildEdition(edition);
}

main();
