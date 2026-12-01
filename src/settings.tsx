import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Dimensions, PixelRatio, useColorScheme } from 'react-native';
import { translate } from './i18n';
import { feedbackDueFrom } from './feedback';
import { cleanSettings } from './settingsClean';
import type { SpokenLanguage } from './speech';
import { loadEntry, useAutosave } from './persist';
import type { Loaded } from './persist';
import type { Edition, Language } from './edition';
import { isIndian } from './types';
import type { Bookmark, HighlightColor, TextMark, TranslationId } from './types';

export type ThemeChoice = 'system' | 'light' | 'sepia' | 'dark';
export type Layout = 'verses' | 'paragraphs';
export type HighlightStyle = 'soft' | 'fluorescent';

export interface Settings {
  translation: TranslationId;
  /** Interface language. */
  language: Language;
  fontSize: number;
  theme: ThemeChoice;
  /** Scripture text in a serif face. */
  serif: boolean;
  /** One verse per line, or verses run together in paragraphs. */
  layout: Layout;
  /** Highlight colours: soft tints of the page, or bright highlighter-pen colours. */
  highlightStyle: HighlightStyle;
  keepAwake: boolean;
  /** The words of Jesus in burgundy, where the Bible marks them. */
  redLetters: boolean;
  /** Malayalam Bibles drawn in Manglish (Malayalam in English letters, src/manglish.ts). */
  manglish: boolean;
  /** On a wide screen (a tablet, or a phone on its side), the edition's own Bible and the KJV side by side. */
  sideBySide: boolean;
  /** Study tools on: tappable words, the Hebrew or Greek words, cross references, parallels, Compare, introductions. Off is a plain reader. */
  study: boolean;
  /** Speaking rate of chapters read aloud: 0.75, 1 or 1.25. */
  readSpeed: number;
  /** The phone's voice chosen for each language read aloud (its identifier); unset, the phone's default. */
  voices: Partial<Record<SpokenLanguage, string>>;
  underlineWords: boolean;
  /** Show the Hebrew or Greek words under each verse. */
  interlinear: boolean;
  /** Interlinear for every verse, or only for verses whose number is tapped. */
  interlinearMode: 'all' | 'tap';
  showTranslit: boolean;
  hideCantillation: boolean;
  bookmarks: Bookmark[];
  /** Verse key "book:chapter:verse" to highlight colour. */
  highlights: Record<string, HighlightColor>;
  /** Parts of verses marked in a colour (marker mode in the reader). */
  marks: TextMark[];
  /** Verse key "book:chapter:verse" to note text. */
  notes: Record<string, string>;
  /** The first-launch tip about tapping words has been dismissed. */
  tipSeen: boolean;
  /** The welcome screens of a new install have been seen (or skipped). */
  welcomeSeen: boolean;
  /** The reader's two hints, each shown once after the welcome: the title, then holding a verse. */
  hintTitleSeen: boolean;
  hintVerseSeen: boolean;
  /** When the reader is next invited to write to us (src/feedback.ts): 0 not yet set, -1 never. */
  feedbackDue: number;
  /** The Indian Bible read last (four-language app): beside the English, and the switch's other side. */
  lastIndian: string;
  /** The Bible shown beside an English one on a wide screen ('' for the default). */
  besideEnglish: string;
  /** The Bible shown beside an Indian one on a wide screen ('' for the default, the KJV). */
  besideIndian: string;
  /** The Bible read before the one open: the swap button's other side (four-language app). */
  previousTranslation: string;
  /** The four-language app has asked the reader's language once, on first opening. */
  languageChosen: boolean;
  /** The note that Hindi words are not linked yet has been dismissed. */
  hindiNoteSeen: boolean;
  /**
   * fontSize is the size shown, whatever the phone's own text size. Before, the phone's
   * setting multiplied it; a size stored then is turned once into the size it looked.
   */
  sizeOwn: boolean;
  // The reading place (position, recent and last chapters) is kept in src/place.ts.
}

const BASE_DEFAULTS: Omit<Settings, 'translation' | 'language'> = {
  fontSize: 19,
  theme: 'system',
  serif: false,
  layout: 'verses',
  highlightStyle: 'soft',
  keepAwake: false,
  redLetters: true,
  manglish: false,
  sideBySide: true,
  study: true,
  readSpeed: 1,
  voices: {},
  underlineWords: false,
  interlinear: false,
  interlinearMode: 'all',
  showTranslit: true,
  hideCantillation: false,
  bookmarks: [],
  highlights: {},
  marks: [],
  notes: {},
  tipSeen: false,
  // Seen already, for an app that was installed before the welcome existed; a new install
  // starts with them unseen (freshStart below).
  welcomeSeen: true,
  hintTitleSeen: true,
  hintVerseSeen: true,
  feedbackDue: 0,
  lastIndian: '',
  besideEnglish: '',
  besideIndian: '',
  previousTranslation: '',
  languageChosen: false,
  hindiNoteSeen: false,
  sizeOwn: true,
};

// The Aa buttons in Settings and pinching the reader step through these: one point at a
// time around the usual sizes and two above, so a pinch grows or shrinks the text gently.
// The largest is 30: above it a line of Malayalam on a phone holds a word or two and long
// words break in the middle. A size chosen before above 30 is read back as 30.
export const FONT_SIZES = [14, 15, 16, 17, 18, 19, 20, 21, 22, 24, 26, 28, 30];

/** The listed size nearest a size the phone's text setting gave, at most the largest. */
export function nearestSize(size: number): number {
  return FONT_SIZES.reduce((best, s) => (Math.abs(s - size) < Math.abs(best - size) ? s : best));
}

function defaultsFor(edition: Edition): Settings {
  // A tablet (shorter side 600 points or more) starts a size up, read from further away;
  // a size once chosen is kept, so this only sets where a new install begins.
  const { width, height } = Dimensions.get('window');
  // The Bible text no longer grows with the phone's text size, so a new install starts at
  // the size that setting would have given.
  const fontSize = nearestSize((Math.min(width, height) >= 600 ? 21 : BASE_DEFAULTS.fontSize) * PixelRatio.getFontScale());
  // The English app reads in a serif, like a printed Bible; the Indian-language faces stay sans.
  return { ...BASE_DEFAULTS, fontSize, serif: edition.id === 'en', translation: edition.defaultTranslation, language: edition.languages[0] };
}

/** The title hint had been seen when the app started: the verse hint waits for the next start. */
export const startedWith = { hintTitleSeen: true };

function load(edition: Edition): Loaded<Settings> {
  const loaded = loadStored(edition);
  // Nothing stored: a new install. It is welcomed and hinted; the older word tip is left
  // out, since the welcome says the same.
  const value = loaded.source === 'new' ? { ...loaded.value, welcomeSeen: false, hintTitleSeen: false, hintVerseSeen: false, tipSeen: true } : loaded.value;
  startedWith.hintTitleSeen = value.hintTitleSeen;
  return { ...loaded, value };
}

function loadStored(edition: Edition): Loaded<Settings> {
  const defaults = defaultsFor(edition);
  return loadEntry(
    `settings.v1.${edition.id}`,
    (raw) => {
      const parsed = JSON.parse(raw) as Partial<Settings>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not settings');
      const merged = cleanSettings(parsed, defaults, FONT_SIZES);
      if (parsed.sizeOwn !== true) {
        merged.fontSize = nearestSize(merged.fontSize * PixelRatio.getFontScale());
        merged.sizeOwn = true;
      }
      // Fields of older versions that moved to src/place.ts.
      for (const old of ['position', 'recent', 'lastChapters']) delete (merged as unknown as Record<string, unknown>)[old];
      if (!edition.translations.includes(merged.translation)) merged.translation = edition.defaultTranslation;
      if (!edition.languages.includes(merged.language)) merged.language = edition.languages[0];
      return merged;
    },
    defaults,
  );
}

interface SettingsContextValue {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
  /** Like update, and written to the phone at once: for typed text when the app is left. */
  commit: (patch: Partial<Settings>) => void;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

// A failed save or an unreadable store is told once per session, not on every change.
let toldSaveFailed = false;
export function tellSaveFailed(language: Language): void {
  if (toldSaveFailed) return;
  toldSaveFailed = true;
  Alert.alert(translate(language, 'saveFailedTitle'), translate(language, 'saveFailed'));
}
const toldLoad = new Set<string>();
/** Tells the reader, once per session, that saved data could not be read or came from a backup. */
export function tellLoadProblem(language: Language, source: Loaded<unknown>['source']): void {
  if ((source !== 'unreadable' && source !== 'backup') || toldLoad.has(source)) return;
  toldLoad.add(source);
  if (source === 'unreadable') Alert.alert(translate(language, 'readFailedTitle'), translate(language, 'readFailed'));
  else Alert.alert(translate(language, 'restoredBackupTitle'), translate(language, 'restoredBackup'));
}

export function SettingsProvider({ edition, children }: { edition: Edition; children: React.ReactNode }) {
  const [loaded] = useState(() => load(edition));
  const [settings, setSettings] = useState<Settings>(() => ({ ...loaded.value, feedbackDue: feedbackDueFrom(loaded.value.feedbackDue, Date.now()) }));
  // Opening another Bible remembers the one left, and an Indian one as the last Indian
  // Bible, for the four-language app's swap and pairing (src/edition.ts).
  const remember = (prev: Settings, patch: Partial<Settings>): Partial<Settings> => {
    if (!patch.translation || patch.translation === prev.translation) return patch;
    return { ...patch, previousTranslation: prev.translation, ...(isIndian(patch.translation) ? { lastIndian: patch.translation } : {}) };
  };
  const update = useCallback((patch: Partial<Settings>) => setSettings((prev) => ({ ...prev, ...remember(prev, patch) })), []);
  useEffect(() => tellLoadProblem(loaded.value.language, loaded.source), [loaded]);
  const language = useRef(settings.language);
  language.current = settings.language;
  // Saved a moment after a change, and at once when the app is left.
  const saveValue = useAutosave(`settings.v1.${edition.id}`, settings, loaded.writable, 300, () => tellSaveFailed(language.current));
  const latest = useRef(settings);
  latest.current = settings;
  const commit = useCallback(
    (patch: Partial<Settings>) => {
      const next = { ...latest.current, ...remember(latest.current, patch) };
      latest.current = next;
      saveValue(next);
      setSettings((prev) => ({ ...prev, ...remember(prev, patch) }));
    },
    [saveValue],
  );
  // The first invitation time is written at once, so it does not move with each start.
  useEffect(() => {
    if (loaded.value.feedbackDue === 0) commit({ feedbackDue: latest.current.feedbackDue });
  }, [loaded, commit]);
  const value = useMemo(() => ({ settings, update, commit }), [settings, update, commit]);
  // The phone's light or dark mode is read here once and handed down with the settings, so
  // a change reaches every verse, memoised or not, while a chapter is open.
  const systemDark = useColorScheme() === 'dark';
  const display = useMemo(
    () => ({ theme: settings.theme, serif: settings.serif, language: settings.language, highlightStyle: settings.highlightStyle, redLetters: settings.redLetters, manglish: settings.manglish, systemDark }),
    [settings.theme, settings.serif, settings.language, settings.highlightStyle, settings.redLetters, settings.manglish, systemDark],
  );
  return (
    <SettingsContext.Provider value={value}>
      <DisplayContext.Provider value={display}>{children}</DisplayContext.Provider>
    </SettingsContext.Provider>
  );
}

/** Settings when inside the provider, null otherwise (used by the loading screen). */
export function useOptionalSettings(): Settings | null {
  return useContext(SettingsContext)?.settings ?? null;
}

/**
 * The few settings that decide how text looks. Verses, the theme and the interface
 * strings read these instead of the whole settings, so a bookmark, a highlight or a
 * marker stroke does not redraw every verse on screen. Null outside the provider.
 */
export interface DisplaySettings {
  theme: Settings['theme'];
  serif: boolean;
  language: Language;
  highlightStyle: HighlightStyle;
  redLetters: boolean;
  /** Malayalam Bibles in Manglish. */
  manglish: boolean;
  /** The phone is in dark mode. */
  systemDark: boolean;
}
const DisplayContext = createContext<DisplaySettings | null>(null);

export function useDisplaySettings(): DisplaySettings | null {
  return useContext(DisplayContext);
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used inside SettingsProvider');
  return ctx;
}
