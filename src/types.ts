export type TranslationId = 'KJV' | 'WEB' | 'BSB' | 'LSV' | 'ASV' | 'MAL' | 'IRV' | 'OMCV' | 'TAM' | 'HIN' | 'MALM';

export interface Translation {
  id: TranslationId;
  name: string;
  /** Has Strong's tags, so words can be tapped and the concordance built. */
  tagged: boolean;
  /** Line height multiplier; scripts with stacked marks need more room. */
  lineHeight: number;
  /** The Indian script the text is in, which has a typeface of its own (src/fonts.ts). */
  script?: 'ml' | 'ta' | 'hi';
  /** The Bible whose text this one shows, drawn another way (the Manglish Sathyavedapusthakam is the 1910's text). */
  source?: TranslationId;
  /** Drawn in Manglish: the Malayalam in English letters (src/manglish.ts). */
  manglish?: boolean;
}

export const TRANSLATIONS: Translation[] = [
  { id: 'KJV', name: 'King James Version', tagged: true, lineHeight: 1.55 },
  // The WEB source's Strong's tags are unreliable, so they are not built (scripts/build-db.mjs).
  { id: 'WEB', name: 'World English Bible', tagged: false, lineHeight: 1.55 },
  // Tagged by its publishers (Berean word tables), via CrossWire's module.
  { id: 'BSB', name: 'Berean Standard Bible', tagged: true, lineHeight: 1.55 },
  // eBible.org's LSV and ASV carry machine-made Strong's tags as unreliable as the WEB's; those
  // are not used. Their words are linked from the KJV's and the BSB's links instead
  // (scripts/lib/project.mjs), and the words left over by scripts/align.mjs --lang lsv, asv.
  { id: 'LSV', name: 'Literal Standard Version', tagged: true, lineHeight: 1.55 },
  { id: 'ASV', name: 'American Standard Version', tagged: true, lineHeight: 1.55 },
  // Tagged by scripts/align.mjs (machine alignment, confident links only).
  { id: 'MAL', name: 'സത്യവേദപുസ്തകം 1910 (Malayalam)', tagged: true, lineHeight: 1.75, script: 'ml' },
  // The 1910 in Manglish, for readers who speak Malayalam but do not read its script. Its rows
  // are the 1910's (dataOf), drawn in English letters; so its word links, notes and words of Jesus
  // are the 1910's too.
  { id: 'MALM', name: 'Sathyavedapusthakam (Manglish)', tagged: true, lineHeight: 1.55, source: 'MAL', manglish: true },
  // The Malayalam IRV (a revision of the 1910) and Biblica's Open Malayalam Contemporary
  // Version, in the Malayalam app: linked as the 1910 is (scripts/align.mjs --lang irv, omcv).
  { id: 'IRV', name: 'ഇന്ത്യൻ റിവൈസ്ഡ് വേർഷൻ (Malayalam IRV)', tagged: true, lineHeight: 1.75, script: 'ml' },
  { id: 'OMCV', name: 'Open Malayalam Contemporary Version', tagged: true, lineHeight: 1.75, script: 'ml' },
  // Tagged by scripts/align.mjs --lang ta, like the Malayalam.
  { id: 'TAM', name: 'இண்டியன் ரிவைஸ்டு வெர்ஸன் (Tamil IRV)', tagged: true, lineHeight: 1.75, script: 'ta' },
  // In the four-language app. Its words are not linked to the Hebrew and Greek yet; the
  // word sheet and the concordance use the KJV meanwhile, as for the WEB.
  { id: 'HIN', name: 'इंडियन रिवाइज्ड वर्जन (Hindi IRV)', tagged: false, lineHeight: 1.7, script: 'hi' },
];

/**
 * The line height for text of a size: the Bible's own spacing up to size 21, then a little
 * closer as the text grows (by up to 0.15 of the size at 30), so big text keeps its lines
 * together instead of floating apart.
 */
export function textLineHeight(size: number, multiplier: number): number {
  return Math.round(size * (multiplier - Math.min(0.15, Math.max(0, size - 21) / 60)));
}

export function translationInfo(id: TranslationId): Translation {
  return TRANSLATIONS.find((t) => t.id === id) ?? TRANSLATIONS[0];
}

/** The Bible whose rows a translation reads from the database: its own, or its source's. */
export const dataOf = (id: TranslationId): TranslationId => translationInfo(id).source ?? id;

/** The English Bibles, whose book names are the English ones of the books table. */
const ENGLISH: TranslationId[] = ['KJV', 'WEB', 'BSB', 'LSV', 'ASV'];
export const isEnglish = (id: TranslationId) => ENGLISH.includes(id);

/** The Indian Bibles (Malayalam, Tamil, Hindi): those with a script of their own, and the Manglish one, which is Malayalam. */
export const isIndian = (id: TranslationId) => !!translationInfo(dataOf(id)).script;

/** The translation whose Strong's tags back the concordance: itself if tagged, else the KJV. */
export function taggedTranslation(id: TranslationId): TranslationId {
  return translationInfo(id).tagged ? id : 'KJV';
}

export interface Book {
  id: number;
  osis: string;
  /** English name. */
  name: string;
  testament: 'OT' | 'NT';
  chapters: number;
  /** Name in each translation's own language, where the source gives one. */
  names: Partial<Record<TranslationId, string>>;
}

export interface Ref {
  book: number;
  chapter: number;
  verse: number;
}

export interface VerseRow extends Ref {
  text: string;
  /** Offset encoded Strong's tags, see scripts/build-db.mjs. */
  tags: string;
  /** 1 when the translation omits this verse (`text` then holds the translators' note); 2 when
   * it joins the verse to an earlier one, "\v 17-18" (`text` then holds that verse's number). */
  omitted: number;
  /** Break before the verse: '' none, 'p' paragraph, 'b' blank line, 'q0'..'q2' poetry line. */
  para: string;
  /** The words of Jesus where the source marks them: "start,end" offsets into text, spaced. */
  jesus?: string;
  /** Drawn in Manglish (a verse of the Manglish Bible, src/queries.ts). */
  manglish?: boolean;
  /** A Malayalam verse that goes on with the sentence of the verse before (src/queries.ts): in Manglish it starts without a capital. */
  continues?: boolean;
}

/** A translators' footnote (kind f) or cross reference (kind x) anchored in a verse. */
export interface Note {
  verse: number;
  n: number;
  /** Character offset in the verse text where the marker belongs. */
  pos: number;
  kind: 'f' | 'x';
  text: string;
}

/** How a Strong's number is rendered in a translation. */
export interface Rendering {
  word: string;
  count: number;
}

export interface Bookmark extends Ref {
  translation: TranslationId;
  added: number;
}

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink';

/** A place in a verse's text: the verse and a character offset into it. */
export interface TextPoint {
  verse: number;
  offset: number;
}

/**
 * A marked stretch of text, from one word to another, possibly in a later verse of the
 * same chapter. Offsets belong to one translation's text, so a mark shows only there.
 */
export interface TextMark {
  id: string;
  translation: TranslationId;
  book: number;
  chapter: number;
  from: TextPoint;
  /** Exclusive: the end of the last marked word. */
  to: TextPoint;
  color: HighlightColor;
  added: number;
}
export const HIGHLIGHT_COLORS: HighlightColor[] = ['yellow', 'green', 'blue', 'pink'];

/** A dictionary entry as listed in search results. */
export interface LexiconHit extends StrongsEntry {
  /** 0 = transliteration or lemma match, 1 = KJV rendering, 2 = definition. */
  rank: number;
}

export interface Heading {
  before_verse: number;
  text: string;
}

export interface StrongsEntry {
  id: string;
  lemma: string | null;
  translit: string | null;
  pron: string | null;
  derivation: string | null;
  definition: string | null;
  kjv_usage: string | null;
  /** A short modern meaning, e.g. "God" or "word; thing". */
  gloss: string | null;
  /** How many times the word is used in the Hebrew or Greek text. */
  uses: number | null;
}

/** A word linked to another through Strong's derivations. */
export interface RelatedWord {
  id: string;
  lemma: string | null;
  gloss: string | null;
}

/** A run of verse text. When `strongs` is set the run is one tagged word or phrase. */
export interface Segment {
  text: string;
  strongs?: string;
  /** Every number a Malayalam compound links to, the chief first (നിത്യജീവൻ: life, eternal). */
  choices?: string[];
}

/** One Hebrew or Greek word of a verse, as shown in the interlinear view. */
export interface OriginalWord {
  text: string;
  translit: string;
  gloss: string;
  /** Empty for words with no dictionary entry (rare). */
  strongs: string;
  /** Grammar code, see src/morph.ts. */
  morph: string;
  flags: number;
  /** For a Textus Receptus or Byzantine word that replaces another, the Nestle-Aland word. */
  alt?: string;
  /**
   * The word the Malayalam Bible being read most often uses for this Hebrew or Greek word,
   * shown under it in place of the English gloss (src/queries.ts usualWords).
   */
  local?: string;
}

export const FLAG_NOT_IN_NA = 1;
export const FLAG_LXX = 2;
export const FLAG_RESTORED = 4;
export const FLAG_NOT_IN_TR = 8;
export const FLAG_NOT_IN_BYZ = 16;
export const FLAG_REPLACES_NA = 32;

/** The word the reader tapped, carried to the word sheet. */
export interface WordPick {
  strongs: string;
  /** English word or phrase that was tapped, if any. */
  word?: string;
  /** The original-language word, when tapped in the interlinear view. */
  original?: OriginalWord;
  /** For a compound word, every number it links to; the sheet offers each. */
  choices?: string[];
  /**
   * Where the tapped word is: its verse, its start offset in the verse text and, when it
   * was tapped in the reader, the translation (so the reader marks it only there).
   */
  at?: Ref & { start: number; translation?: TranslationId };
  /**
   * For each number the tapped word links to: which of the verse's words with that number
   * it is, and how many there are (the 2nd of 3), to pick the matching Hebrew or Greek word.
   */
  nth?: Record<string, [number, number]>;
}
