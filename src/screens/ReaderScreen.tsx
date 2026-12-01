import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, Animated, AppState, BackHandler, Easing, FlatList, Share, StyleSheet, Text, TextInput, useWindowDimensions, View, Platform } from 'react-native';
import { Pressable } from '../components/Pressable';
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ViewStyle, ViewToken } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSQLiteContext } from 'expo-sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useKeepAwake } from 'expo-keep-awake';
import { READ_SPEEDS, spokenText, useReadAloud, voiceFor } from '../readAloud';
import { hasVoice } from '../speech';
import { afterSheet } from '../platform';
import { usesBuiltinVoice } from '../builtinVoice';
import Constants from 'expo-constants';
import { hideBar, showBar } from '../mediaBar';
import { CompareSheet } from '../components/CompareSheet';
import { useIsFocused } from '@react-navigation/native';
import { HEADER_MAX_FONT_SCALE, Header, HeaderIconButton, SHORT_SCREEN } from '../components/Header';
import { useHardwareKeys } from '../keys';
import { TabBar, tabBarHeight } from '../components/TabBar';
import { LinearGradient } from 'expo-linear-gradient';
import { AppSwitch } from '../components/AppSwitch';
import { Icon, IconButton } from '../components/Icon';
import type { IconName } from '../components/Icon';
import { besideBible, besideSlot, isMultilingual, pairedBible, useEdition } from '../edition';
import { languageScript, scriptOf, scriptureFont } from '../fonts';
import type { Script } from '../fonts';
import { shortBookName } from '../shortNames';
import { PassagePicker } from '../components/PassagePicker';
import { LANGUAGE_WORD, NATIVE_BIBLE_NAME, bibleLabel, bibleName, englishName, translate, translationName, useT } from '../i18n';
import { InterlinearVerse } from '../components/InterlinearVerse';
import { MarkableVerse } from '../components/MarkableVerse';
import type { WordSlot } from '../components/MarkableVerse';
import { addMark, comparePoints, eraseMarks, markRanges } from '../marks';
import { pageName, useNotebook } from '../notebook';
import { SheetAction, SimpleSheet } from '../components/SimpleSheet';
import { noteLetter, VerseText } from '../components/VerseText';
import { countCrossRefs, getBeside, getChapter, getCrossRefs, getInterlinear, getNotes, mapRef } from '../queries';
import type { CrossRef, LinkKind } from '../queries';
import type { ChapterData } from '../queries';
import { FONT_SIZES, startedWith, useSettings } from '../settings';
import { Hint } from '../components/Hint';
import type { Spot } from '../components/Hint';
import type { Settings } from '../settings';
import { getPlace, moveMainReader, savePlaceNow, selectBook, selectChapter, selectLastChapters, updatePlace, usePlace } from '../place';
import type { Position } from '../place';
import { MAX_CONTENT_WIDTH, bookName, flattenVerse, formatRef, parseSegments, shareRef, shareText } from '../text';
import { shownLineHeight, shownScript, shownText, showsManglish } from '../shownText';
import { useTheme } from '../theme';
import { useWriteToUs } from '../writeToUs';
import { FEEDBACK_NEVER, feedbackCardDue, feedbackLater } from '../feedback';
import type { Theme } from '../theme';
import { HIGHLIGHT_COLORS, isEnglish, isIndian, textLineHeight, translationInfo } from '../types';
import type { Book, HighlightColor, Note, OriginalWord, Ref, TextPoint, TranslationId, VerseRow, WordPick } from '../types';

// Width at each screen edge where a horizontal swipe belongs to the system back gesture.
const EDGE = 32;

interface Props {
  books: Book[];
  /** Open at this verse with a place of its own (a reader pushed from a list). */
  jumpTo?: Ref;
  /** Present when the reader was opened from a list; goes back to it. */
  onBack?: () => void;
  backLabel?: string;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  /** Opens the How to use page (from the first-time tip). */
  onOpenHowTo: () => void;
  /** Open a notebook page; `isNew` for one just made from a verse. */
  onOpenNotePage: (id: string, isNew?: boolean) => void;
  onOpenCard: (ref: Ref, translation: TranslationId) => void;
  /** Opens the introduction to a book. */
  onOpenIntro: (book: number) => void;
  /** Open a verse in a reader of its own; `from` names where it was opened from, for going back. */
  onOpenRef: (ref: Ref, from: string) => void;
  onWord: (pick: WordPick) => void;
  /** The main reader shows the bottom tab bar; a reader opened from a list does not. */
  tabs?: boolean;
}

type Item =
  | { kind: 'heading'; key: string; text: string }
  | { kind: 'verse'; key: string; verse: VerseRow }
  | { kind: 'para'; key: string; verses: VerseRow[] };

/** Group a chapter's verses into paragraphs and poetry lines using the breaks the source marks. */
function groupParagraphs(verses: VerseRow[], headings: { before_verse: number; text: string }[]): Item[] {
  const out: Item[] = [];
  let current: VerseRow[] | null = null;
  for (const v of verses) {
    // A verse joined to the one before (\v 17-18) is already read there: running text leaves it out.
    if (v.omitted === 2) continue;
    let broke = false;
    for (const h of headings) {
      if (h.before_verse === v.verse) {
        out.push({ kind: 'heading', key: `h${h.before_verse}`, text: h.text });
        broke = true;
      }
    }
    const standalone = v.verse === 0 || v.omitted === 1 || v.para.startsWith('q') || v.para === 'b';
    if (standalone) {
      out.push({ kind: 'para', key: `p${v.verse}`, verses: [v] });
      current = null;
      continue;
    }
    if (current === null || broke || v.para === 'p') {
      current = [v];
      out.push({ kind: 'para', key: `p${v.verse}`, verses: current });
    } else {
      current.push(v);
    }
  }
  return out;
}

function firstVerseOf(item: Item): number | null {
  return item.kind === 'verse' ? item.verse.verse : item.kind === 'para' ? item.verses[0].verse : null;
}

interface ChapterContent extends ChapterData {
  notes: Map<number, Note[]>;
}

// The last few chapters read, and the ones either side, so turning a page does not
// wait on the database.
const chapterCache = new Map<string, Promise<ChapterContent>>();

/** Side by side needs this much width (a tablet, or a phone on its side) and uses at most the other. */
const SIDE_BY_SIDE_MIN_WIDTH = 720;
const SIDE_BY_SIDE_MAX_WIDTH = 1200;

function loadChapter(db: SQLiteDatabase, translation: TranslationId, book: number, chapter: number): Promise<ChapterContent> {
  const key = `${translation}:${book}:${chapter}`;
  const hit = chapterCache.get(key);
  if (hit) {
    chapterCache.delete(key);
    chapterCache.set(key, hit);
    return hit;
  }
  const load = Promise.all([getChapter(db, translation, book, chapter), getNotes(db, translation, book, chapter)]).then(([data, notes]) => ({
    ...data,
    notes,
  }));
  chapterCache.set(key, load);
  load.catch(() => chapterCache.delete(key));
  while (chapterCache.size > 8) chapterCache.delete(chapterCache.keys().next().value as string);
  return load;
}

/** Starts loading a chapter, so the reader finds it ready. */
export function preloadChapter(db: SQLiteDatabase, translation: TranslationId, book: number, chapter: number): void {
  loadChapter(db, translation, book, chapter).catch(() => undefined);
}

/** The chapter before or after, crossing into the neighbouring book. */
function neighbour(books: Book[], book: number, chapter: number, delta: 1 | -1): { book: number; chapter: number } | null {
  const idx = books.findIndex((b) => b.id === book);
  if (idx < 0) return null;
  const next = chapter + delta;
  if (next >= 1 && next <= books[idx].chapters) return { book, chapter: next };
  const other = books[idx + delta];
  if (!other) return null;
  return { book: other.id, chapter: delta === 1 ? 1 : other.chapters };
}

/** A word in marker mode as measured on screen, in window coordinates at the time of measuring. */
interface WordBox {
  verse: number;
  start: number;
  end: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The word under a point, or the one nearest to it (a finger between words or past a line's end). */
function nearestWord(boxes: WordBox[], x: number, y: number): WordBox | null {
  let best: WordBox | null = null;
  let bestScore = Infinity;
  for (const b of boxes) {
    const dy = Math.max(0, b.top - y, y - b.bottom);
    const dx = Math.max(0, b.left - x, x - b.right);
    const score = dy * 1000 + dx;
    if (score < bestScore) {
      best = b;
      bestScore = score;
    }
  }
  return best;
}

/** The stretch from one word to another, whichever comes first. */
function spanOf(a: WordBox, b: WordBox): { from: TextPoint; to: TextPoint } {
  const [first, last] = a.verse < b.verse || (a.verse === b.verse && a.start <= b.start) ? [a, b] : [b, a];
  return { from: { verse: first.verse, offset: first.start }, to: { verse: last.verse, offset: last.end } };
}

// The colour marker mode starts with: the one used last.
let lastMarkColor: HighlightColor = 'yellow';

// Height of the band at the top and bottom of the text where a marking finger scrolls it.
const SCROLL_BAND = 56;
/** An Indian Bible's language, in English, under its name in the four-language app's list. */
const LANGUAGE_IN_ENGLISH: Partial<Record<TranslationId, string>> = { MAL: 'Malayalam', MALM: 'Malayalam', TAM: 'Tamil', HIN: 'Hindi' };

function KeepAwake() {
  useKeepAwake();
  return null;
}

/** Highlight colours as TalkBack says them, in the interface language. */
const COLOUR_NAMES = { yellow: 'colourYellow', green: 'colourGreen', blue: 'colourBlue', pink: 'colourPink' } as const;

export function ReaderScreen({ books, jumpTo, onBack, backLabel, onOpenSearch, onOpenSettings, onOpenHowTo, onOpenNotePage, onOpenCard, onOpenIntro, onOpenRef, onWord, tabs = false }: Props) {
  const db = useSQLiteContext();
  const theme = useTheme();
  const t = useT();
  const edition = useEdition();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // A phone on its side: the bars take less height, so more of the text shows.
  const { settings, update, commit } = useSettings();
  // The settings as they are now, for an undo that comes after other changes.
  const latestSettings = useRef(settings);
  latestSettings.current = settings;
  const {
    translation,
    fontSize,
    underlineWords: underlineSetting,
    interlinear: interlinearSetting,
    interlinearMode,
    showTranslit,
    hideCantillation,
    tipSeen,
    feedbackDue,
    hindiNoteSeen,
    bookmarks,
    highlights,
    notes: userNotes,
    marks,
    layout,
    keepAwake,
  } = settings;
  // A reader pushed from a list keeps its own place; the main reader uses the saved one.
  const [ownPosition, setOwnPosition] = useState<{ book: number; chapter: number } | null>(
    jumpTo ? { book: jumpTo.book, chapter: jumpTo.chapter } : null,
  );
  // The main reader follows the saved place; it redraws only when the chapter changes,
  // not when the first verse on screen is saved.
  const mainBook = usePlace(selectBook);
  const mainChapter = usePlace(selectChapter);
  const mainPosition = useMemo(() => ({ book: mainBook, chapter: mainChapter }), [mainBook, mainChapter]);
  const position: Position = ownPosition ?? mainPosition;
  const pushed = ownPosition !== null;
  // Marker mode: the colour a finger marks words with, or the eraser; null while reading.
  const [markTool, setMarkTool] = useState<HighlightColor | 'erase' | null>(null);
  const marking = markTool !== null;
  // A new install's two hints, in the reader that opens with the app (not one opened from
  // Saved or Search): the title's drop-downs first, and at a later start holding a verse.
  const hint: 'title' | 'verse' | null =
    onBack || marking || !settings.welcomeSeen ? null : !settings.hintTitleSeen ? 'title' : !settings.hintVerseSeen && startedWith.hintTitleSeen ? 'verse' : null;
  const rootRef = useRef<View>(null);
  const titleSpot = useRef<View>(null);
  const verseSpot = useRef<View>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  // Where the hint points: undefined until it has been looked for, null when not found.
  const [spot, setSpot] = useState<Spot | null | undefined>(undefined);
  // On a wide screen the edition's own Bible stands on the left and the KJV beside it,
  // verse by verse (Settings: side by side). Marker mode keeps one column. In the
  // four-language app the Indian Bible is the one open or read last (src/edition.ts).
  // The Bible's text in Manglish: the Manglish Bible, or a Malayalam one by the setting.
  const manglishOn = showsManglish(translation, settings.manglish);
  const multilingual = isMultilingual(edition);
  const nativeBible = pairedBible(edition, translation, settings.lastIndian, settings.language);
  // Side by side pairs an Indian Bible with an English one; in the four-language app, before
  // any Indian Bible has been read, the first of them.
  const sideBible = nativeBible ?? edition.translations.find((id) => isIndian(id)) ?? null;
  const sideBySide = !!sideBible && settings.sideBySide && windowWidth >= SIDE_BY_SIDE_MIN_WIDTH && !marking;
  // A plain reader without the study tools: no tappable words, no Hebrew or Greek, and the
  // verse menu without cross references, parallels, Compare and Words in this verse.
  const study = settings.study;
  const writeToUs = useWriteToUs();
  const interlinear = study && interlinearSetting;
  const underlineWords = study && underlineSetting;
  // The words being marked while a finger is down, and whether one is (the list then holds still).
  const [selection, setSelection] = useState<{ from: TextPoint; to: TextPoint } | null>(null);
  const [dragging, setDragging] = useState(false);
  // Paragraph layout cannot hold the interlinear cells or the words of marker mode, so those
  // use one verse per line.
  const paragraphs = layout === 'paragraphs' && !interlinear && !marking && !sideBySide;
  const [items, setItems] = useState<Item[] | null>(null);
  // The third verse (or paragraph) of the chapter stands for "a verse" in the second hint.
  const hintKey = useMemo(() => {
    if (hint !== 'verse' || !items) return null;
    const rows = items.filter((it) => it.kind !== 'heading');
    return (rows[2] ?? rows[0])?.key ?? null;
  }, [hint, items]);
  // Once the screen has settled, the hinted thing's place within the reader is measured.
  useEffect(() => {
    setSpot(undefined);
    if (!hint || !items) return;
    const timer = setTimeout(() => {
      const target = hint === 'title' ? titleSpot.current : verseSpot.current;
      const root = rootRef.current;
      if (!target || !root) return setSpot(null);
      root.measureInWindow((rx, ry) => {
        target.measureInWindow((x, y, width, height) => {
          // A verse scrolled off the screen is not pointed at: the hint then stands alone.
          const top = y - ry;
          const onScreen = width > 0 && height > 0 && top >= 0 && top + height <= area.height;
          setSpot(onScreen ? { x: x - rx - 6, y: top - 4, width: width + 12, height: height + 8 } : null);
        });
      });
    }, 700);
    return () => clearTimeout(timer);
  }, [hint, items, hintKey, area.width, area.height]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Original words with the chapter they belong to, so a page turn never shows the last chapter's.
  const [original, setOriginal] = useState<{ key: string; words: Map<number, OriginalWord[]> } | null>(null);
  const [notes, setNotes] = useState<Map<number, Note[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [flash, setFlash] = useState<number | null>(null);
  const [note, setNote] = useState<{ verse: VerseRow; note: Note } | null>(null);
  const [actions, setActions] = useState<VerseRow | null>(null);
  const [wordsFor, setWordsFor] = useState<VerseRow | null>(null);
  const [compare, setCompare] = useState<Ref | null>(null);
  // Whether the verse sheet's study tools are shown (kept from one verse to the next).
  const [studyOpen, setStudyOpen] = useState(false);
  // The passage picker, from the title: any book and chapter in two taps.
  const [picking, setPicking] = useState(false);
  const lastChapters = usePlace(selectLastChapters);
  // Cross references and parallel passages: how many the verse in the menu has, and the list once opened.
  const [crossCount, setCrossCount] = useState<{ key: string; n: number; parallels: number } | null>(null);
  const [cross, setCross] = useState<{ verse: VerseRow; kind: LinkKind; list: CrossRef[] | null } | null>(null);
  useEffect(() => {
    if (!actions) return;
    let cancelled = false;
    const key = bookmarkKey(actions);
    Promise.all([countCrossRefs(db, translation, actions).catch(() => 0), countCrossRefs(db, translation, actions, 'parallels').catch(() => 0)])
      .then(([n, parallels]) => !cancelled && setCrossCount({ key, n, parallels }))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actions, db, translation]);
  const openCross = (verse: VerseRow, kind: LinkKind) => {
    setActions(null);
    setCross({ verse, kind, list: null });
    getCrossRefs(db, translation, verse, kind)
      .then((list) => setCross((c) => (c && c.verse === verse && c.kind === kind ? { verse, kind, list } : c)))
      .catch(() => setCross((c) => (c && c.verse === verse && c.kind === kind ? { verse, kind, list: [] } : c)));
  };
  const [noteEditor, setNoteEditor] = useState<{ verse: VerseRow; text: string } | null>(null);
  // The verse being added to the notebook, while its page is chosen.
  const [toNotebook, setToNotebook] = useState<VerseRow | null>(null);
  const notebook = useNotebook();
  // A short message at the foot of the page; one with an undo stays longer and takes taps.
  const [toastState, setToastState] = useState<{ text: string; undo?: () => void } | null>(null);
  const toast = toastState?.text ?? null;
  const setToast = useCallback((text: string | null, undo?: () => void) => setToastState(text ? { text, undo } : null), []);
  // Said by a screen reader too, since the toast itself takes no focus.
  useEffect(() => {
    if (toast) AccessibilityInfo.announceForAccessibility(toast);
  }, [toast]);
  const listRef = useRef<FlatList<Item>>(null);

  const book = books.find((b) => b.id === position.book) ?? books[0];
  const chapterKey = `${position.book}:${position.chapter}`;
  const originalKey = `${translation}:${chapterKey}`;
  const originalWords = original?.key === originalKey ? original.words : null;

  // Where to scroll once the next verses are on screen: a verse (flashed after a jump
  // from a list), or the top. The main reader opens where it was left.
  const scrollTarget = useRef<{ verse?: number; flash: boolean } | null>(
    jumpTo ? { verse: jumpTo.verse, flash: true } : getPlace().position.verse !== undefined ? { verse: getPlace().position.verse, flash: false } : null,
  );
  const shownKey = useRef<string | null>(null);
  // The scroll the list is asked for, kept for its retry when the row is not laid out yet.
  const pendingScroll = useRef<{ index: number; viewPosition: number } | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A scroll made a moment later must still fit the rows then on screen: scrollToIndex
  // past the end throws, and thrown from a timer it closes the app. One meant for a
  // chapter no longer shown is dropped.
  const itemsRef = useRef<Item[] | null>(null);
  itemsRef.current = items;
  const scrollToRow = useCallback((row: { index: number; viewPosition: number }, forChapter: string | null) => {
    const rows = itemsRef.current;
    if (!rows || row.index < 0 || row.index >= rows.length || shownKey.current !== forChapter) return;
    listRef.current?.scrollToIndex({ ...row, animated: false });
  }, []);
  // The first verse on screen, for keeping the place across a translation switch and a relaunch.
  const firstVisible = useRef<{ key: string; verse: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    loadChapter(db, translation, position.book, position.chapter)
      .then(({ verses, headings, notes: noteMap }) => {
        if (cancelled) return;
        let out: Item[];
        if (paragraphs) {
          out = groupParagraphs(verses, headings);
        } else {
          out = [];
          for (const v of verses) {
            for (const h of headings) {
              if (h.before_verse === v.verse) out.push({ kind: 'heading', key: `h${h.before_verse}`, text: h.text });
            }
            out.push({ kind: 'verse', key: `v${v.verse}`, verse: v });
          }
        }
        if (shownKey.current !== chapterKey) {
          // A new chapter starts at the top unless a verse was asked for.
          if (!scrollTarget.current) scrollTarget.current = { flash: false };
          shownKey.current = chapterKey;
          setExpanded(new Set());
          const recent = getPlace().recent;
          if (recent[0]?.book !== position.book || recent[0]?.chapter !== position.chapter) {
            updatePlace({
              recent: [{ book: position.book, chapter: position.chapter }, ...recent.filter((r) => r.book !== position.book || r.chapter !== position.chapter)].slice(0, 8),
            });
          }
        }
        setNotes(noteMap);
        setItems(out);
        for (const delta of [1, -1] as const) {
          const n = neighbour(books, position.book, position.chapter, delta);
          if (n) loadChapter(db, translation, n.book, n.chapter).catch(() => undefined);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, translation, position.book, position.chapter, paragraphs, attempt]);

  // The Hebrew or Greek words are loaded only while the interlinear view is on.
  useEffect(() => {
    if (!interlinear) {
      setOriginal(null);
      return;
    }
    let cancelled = false;
    let prefetch: ReturnType<typeof setTimeout> | null = null;
    getInterlinear(db, position.book, position.chapter, translation)
      .then((words) => {
        if (cancelled) return;
        setOriginal({ key: originalKey, words });
        // Decode the chapters either side a moment later, so turning the page shows the words at once.
        prefetch = setTimeout(() => {
          for (const delta of [1, -1] as const) {
            const n = neighbour(books, position.book, position.chapter, delta);
            if (n) getInterlinear(db, n.book, n.chapter, translation).catch(() => undefined);
          }
        }, 400);
      })
      .catch(() => {
        if (!cancelled) setOriginal({ key: originalKey, words: new Map() });
      });
    return () => {
      cancelled = true;
      if (prefetch) clearTimeout(prefetch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, interlinear, position.book, position.chapter, translation]);

  // Scroll once the verses a scroll was waiting for are on screen. With every verse's
  // Hebrew or Greek words shown, a scroll to a verse also waits for the words: they make
  // the rows above it taller, and scrolling first would land on an earlier verse.
  const wordsReady = !(interlinear && interlinearMode === 'all' && !marking) || !!originalWords;
  const jumpTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (jumpTimer.current) clearTimeout(jumpTimer.current);
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );
  useEffect(() => {
    const target = scrollTarget.current;
    if (!items || !target) return;
    if (target.verse !== undefined && !wordsReady) return;
    scrollTarget.current = null;
    const index =
      target.verse === undefined
        ? -1
        : items.findIndex(
            (it) => (it.kind === 'verse' && it.verse.verse === target.verse) || (it.kind === 'para' && it.verses.some((v) => v.verse === target.verse)),
          );
    if (index < 0) {
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
      return;
    }
    // A jump shows the verse a little below the top; a restored place puts it at the top,
    // so the verse saved next time is the same one.
    pendingScroll.current = { index, viewPosition: target.flash ? 0.15 : 0 };
    const forChapter = shownKey.current;
    if (jumpTimer.current) clearTimeout(jumpTimer.current);
    jumpTimer.current = setTimeout(() => {
      jumpTimer.current = null;
      if (pendingScroll.current) scrollToRow(pendingScroll.current, forChapter);
      if (target.flash) setFlash(target.verse ?? null);
    }, 60);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, wordsReady]);

  // Keep the place when the Hebrew or Greek words or marker mode are switched on or off.
  // The rows change height once the words arrive, and in paragraph layout the list is
  // rebuilt verse by verse, so the list is scrolled back to the verse that was at the top
  // once the new rows are in (not before: the old list or missing words would put it in
  // the wrong place). Marker mode opened from a verse's sheet brings that verse back instead.
  const restoreVerse = useRef<{ verse: number; viewPosition: number } | null>(null);
  const markFrom = useRef<number | null>(null);
  const lastView = useRef({ interlinear, marking });
  if (lastView.current.interlinear !== interlinear || lastView.current.marking !== marking) {
    lastView.current = { interlinear, marking };
    const seen = firstVisible.current;
    restoreVerse.current =
      markFrom.current !== null ? { verse: markFrom.current, viewPosition: 0.15 } : seen && seen.key === chapterKey ? { verse: seen.verse, viewPosition: 0 } : null;
    markFrom.current = null;
  }
  useEffect(() => {
    const target = restoreVerse.current;
    if (target === null || !items) return;
    if (interlinear && !marking && !originalWords) return;
    if (paragraphs !== items.some((it) => it.kind === 'para')) return;
    restoreVerse.current = null;
    const { verse, viewPosition } = target;
    const index = items.findIndex((it) => (it.kind === 'verse' && it.verse.verse === verse) || (it.kind === 'para' && it.verses.some((v) => v.verse === verse)));
    if (index < 0) return;
    pendingScroll.current = { index, viewPosition };
    const forChapter = shownKey.current;
    setTimeout(() => scrollToRow({ index, viewPosition }, forChapter), 80);
  }, [items, originalWords, interlinear, marking, paragraphs]);

  // Remember the first verse on screen, so the main reader reopens there.
  const placeRef = useRef({ pushed, chapterKey, position });
  placeRef.current = { pushed, chapterKey, position };
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSeenVerse = useCallback(() => {
    saveTimer.current = null;
    const now = placeRef.current;
    const seen = firstVisible.current;
    if (!seen || seen.key !== now.chapterKey || getPlace().position.verse === seen.verse) return;
    updatePlace({ position: { book: now.position.book, chapter: now.position.chapter, verse: seen.verse } });
  }, []);
  useEffect(() => () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
  }, []);
  // Timers stop when Android puts the app away, so a place still waiting is saved now.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' || !saveTimer.current) return;
      clearTimeout(saveTimer.current);
      saveSeenVerse();
      savePlaceNow();
    });
    return () => sub.remove();
  }, [saveSeenVerse]);
  const viewability = useRef({ itemVisiblePercentThreshold: 10 }).current;
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken<Item>[] }) => {
    const verse = viewableItems.map((v) => (v.item ? firstVerseOf(v.item) : null)).find((v): v is number => v !== null);
    if (verse === undefined) return;
    const place = placeRef.current;
    if (shownKey.current !== place.chapterKey) return; // still showing the previous chapter
    firstVisible.current = { key: place.chapterKey, verse };
    if (place.pushed) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => saveSeenVerse(), 1000);
  }).current;

  useEffect(() => {
    if (flash === null) return;
    const timer = setTimeout(() => setFlash(null), 1800);
    return () => clearTimeout(timer);
  }, [flash]);

  useEffect(() => {
    if (!toastState) return;
    const timer = setTimeout(() => setToastState(null), toastState.undo ? 6000 : 1600);
    return () => clearTimeout(timer);
  }, [toastState]);

  const moveTo = useCallback(
    (target: { book: number; chapter: number }, extra: Partial<Settings> = {}) => {
      if (pushed) {
        setOwnPosition({ book: target.book, chapter: target.chapter });
        if (Object.keys(extra).length > 0) update(extra);
      } else {
        moveMainReader({ book: target.book, chapter: target.chapter });
        if (Object.keys(extra).length > 0) update(extra);
      }
    },
    [pushed, update],
  );

  const go = useCallback(
    (delta: 1 | -1) => {
      const n = neighbour(books, position.book, position.chapter, delta);
      if (!n) return;
      scrollTarget.current = { flash: false };
      moveTo(n);
    },
    [books, position.book, position.chapter, moveTo],
  );

  const goRef = useRef(go);
  goRef.current = go;
  // A keyboard (a Chromebook's): the arrows turn the chapter, Ctrl+F opens search. Only the
  // reader on top listens, and not while marking or under a sheet (src/keys.ts).
  const focused = useIsFocused();
  useHardwareKeys((key) => (key === 'find' ? onOpenSearch() : go(key === 'left' ? -1 : 1)), focused && !marking);

  // Reading the chapter aloud with the phone's voice, verse by verse, on into the next chapter.
  const chapterVerses = useMemo(() => {
    if (!items) return null;
    const out: VerseRow[] = [];
    for (const it of items) {
      if (it.kind === 'verse') out.push(it.verse);
      else if (it.kind === 'para') out.push(...it.verses);
    }
    return out.filter((v) => !v.omitted && spokenText(v) !== '');
  }, [items]);
  const readOn = useCallback(() => {
    const n = neighbour(books, position.book, position.chapter, 1);
    if (!n) return false;
    scrollTarget.current = { flash: false };
    moveTo(n);
    return true;
  }, [books, position.book, position.chapter, moveTo]);
  const reading = useReadAloud({ chapterKey, verses: chapterVerses, translation, rate: settings.readSpeed, voice: settings.voices[voiceFor(translation)], nextChapter: readOn });
  const readingVerse = reading.verse;
  // The play bar outside the app (notifications, lock screen) while this reader reads.
  const barKey = useRef(Symbol('reader')).current;
  const readingRef = useRef(reading);
  readingRef.current = reading;
  useEffect(() => {
    if (!reading.active) {
      hideBar(barKey);
      return;
    }
    const title = readingVerse ? formatRef(books, { book: position.book, chapter: position.chapter, verse: readingVerse }, translation) : `${bookName(books, position.book, translation)} ${position.chapter}`;
    showBar(
      barKey,
      title,
      Constants.expoConfig?.name ?? '',
      reading.playing,
      { channel: t('readAloudSection'), previous: t('previousVerse'), play: t('resumeReading'), pause: t('pauseReading'), next: t('nextVerse') },
      {
        play: () => readingRef.current.resume(),
        pause: () => readingRef.current.pause(),
        next: () => readingRef.current.step(1),
        previous: () => readingRef.current.step(-1),
        stop: () => readingRef.current.stop(),
      },
    );
  }, [reading.active, reading.playing, readingVerse, books, position.book, position.chapter, translation, t, barKey]);
  useEffect(() => () => hideBar(barKey), [barKey]);
  // The verse being read is kept in view until the reader scrolls the page themselves.
  const [following, setFollowing] = useState(true);
  useEffect(() => {
    if (readingVerse === null || !following) return;
    const rows = itemsRef.current;
    if (!rows) return;
    const index = rows.findIndex((it) => (it.kind === 'verse' && it.verse.verse === readingVerse) || (it.kind === 'para' && it.verses.some((v) => v.verse === readingVerse)));
    if (index < 0) return;
    listRef.current?.scrollToIndex({ index, viewPosition: 0.2, animated: true });
  }, [readingVerse, following, items]);
  const NO_VOICE = { english: 'noEnglishVoice', malayalam: 'noMalayalamVoice', tamil: 'noTamilVoice', hindi: 'noHindiVoice' } as const;
  const NO_VOICE_IOS = { english: 'noEnglishVoice', malayalam: 'noMalayalamVoiceIos', tamil: 'noTamilVoiceIos', hindi: 'noHindiVoiceIos' } as const;
  const startReading = async (from?: number) => {
    setActions(null);
    if (marking) setMarkTool(null);
    const language = voiceFor(translation) as keyof typeof NO_VOICE;
    if (!usesBuiltinVoice(translation, settings.voices[language]) && (await hasVoice(language)) === false) {
      // An iPhone gets its voices from its own Settings, not from Google's.
      Alert.alert(t('noVoiceTitle'), t((Platform.OS === 'ios' ? NO_VOICE_IOS : NO_VOICE)[language]));
      return;
    }
    setFollowing(true);
    const seen = firstVisible.current;
    reading.start(from ?? (seen && seen.key === chapterKey ? seen.verse : undefined));
  };
  const cycleSpeed = () => {
    const i = READ_SPEEDS.indexOf(settings.readSpeed);
    update({ readSpeed: READ_SPEEDS[(i + 1) % READ_SPEEDS.length] });
  };
  // Swipe left for the next chapter, right for the previous. Vertical movement fails the
  // gesture quickly so scrolling is unaffected, and a swipe starting at either edge is
  // left to Android's back gesture.
  // Swiping left or right turns the chapter like a page: the page follows the finger, the
  // chapter it leads to is named at the edge, and a long swipe or a quick flick carries the
  // page off the screen while the next chapter slides in from the other side; a slightly
  // slanted swipe still counts, a mostly upright one is a scroll.
  const swipeX = useRef(new Animated.Value(0)).current;
  const pageWidth = useRef(windowWidth);
  pageWidth.current = windowWidth;
  // The side the next chapter comes in from, once a swipe has turned the page.
  const slideIn = useRef<1 | -1 | null>(null);
  const slideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = useCallback(() => {
    if (slideTimer.current) clearTimeout(slideTimer.current);
    slideTimer.current = null;
    slideIn.current = null;
    Animated.timing(swipeX, { toValue: 0, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [swipeX]);
  const [swipeTo, setSwipeTo] = useState<1 | -1 | null>(null);
  const swipeDir = useRef<1 | -1 | null>(null);
  const swipeEnds = useRef({ atStart: false, atEnd: false });
  const showSwipe = (dir: 1 | -1 | null) => {
    if (swipeDir.current === dir) return;
    swipeDir.current = dir;
    setSwipeTo(dir);
  };
  const swipe = useMemo(
    () =>
      Gesture.Pan()
        .hitSlop({ left: -EDGE, right: -EDGE })
        .maxPointers(1)
        .activeOffsetX([-20, 20])
        .failOffsetY([-35, 35])
        .runOnJS(true)
        .onUpdate((e) => {
          const dir: 1 | -1 = e.translationX < 0 ? 1 : -1;
          const blocked = dir === 1 ? swipeEnds.current.atEnd : swipeEnds.current.atStart;
          // Past the first or last chapter the page only gives a little.
          swipeX.setValue(e.translationX * (blocked ? 0.15 : 1));
          showSwipe(blocked || Math.abs(e.translationX) < 24 ? null : dir);
        })
        .onEnd((e) => {
          const dir: 1 | -1 = e.translationX < 0 ? 1 : -1;
          const blocked = dir === 1 ? swipeEnds.current.atEnd : swipeEnds.current.atStart;
          const far = Math.abs(e.translationX) > 70;
          const flick = Math.abs(e.velocityX) > 500 && Math.abs(e.translationX) > 25 && Math.sign(e.velocityX) === Math.sign(e.translationX);
          if (!blocked && (far || flick)) {
            const width = pageWidth.current;
            // The rest of the way off, at the finger's speed or a little quicker.
            const left = width - Math.abs(e.translationX);
            const duration = Math.max(90, Math.min(200, Math.abs(e.velocityX) > 0 ? (left / Math.abs(e.velocityX)) * 1000 : 200));
            Animated.timing(swipeX, { toValue: -dir * width, duration, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(() => {
              // The next chapter waits off the other side until its verses are in.
              slideIn.current = dir;
              swipeX.setValue(dir * width);
              showSwipe(null);
              goRef.current(dir);
              if (slideTimer.current) clearTimeout(slideTimer.current);
              slideTimer.current = setTimeout(settle, 700);
            });
          } else {
            Animated.spring(swipeX, { toValue: 0, useNativeDriver: true, bounciness: 0, speed: 20 }).start();
            showSwipe(null);
          }
        })
        .onFinalize((_e, success) => {
          if (success) return;
          Animated.spring(swipeX, { toValue: 0, useNativeDriver: true, bounciness: 0, speed: 20 }).start();
          showSwipe(null);
        }),
    [],
  );

  // A turned page's chapter slides in once its verses are there (they are read ahead, so
  // this is at once); if they are slow, it comes in after a moment anyway.
  useEffect(() => {
    if (!slideIn.current || !items || shownKey.current !== chapterKey) return;
    const timer = setTimeout(settle, 30);
    return () => clearTimeout(timer);
  }, [items, chapterKey, settle]);
  useEffect(() => () => {
    if (slideTimer.current) clearTimeout(slideTimer.current);
  }, []);

  // Pinch the text to change its size: spreading two fingers steps up through the text
  // sizes, pinching steps down. Each step applies at once, with a tick and a note of the
  // size; on release the verse that was at the top of the screen is brought back there.
  const pinchStart = useRef(fontSize);
  const pinchRef = useRef({ fontSize, items, update });
  pinchRef.current = { fontSize, items, update };
  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .runOnJS(true)
        .onStart(() => {
          pinchStart.current = pinchRef.current.fontSize;
        })
        .onUpdate((e) => {
          const wanted = pinchStart.current * e.scale;
          const size = FONT_SIZES.reduce((best, s) => (Math.abs(s - wanted) < Math.abs(best - wanted) ? s : best), FONT_SIZES[0]);
          if (size === pinchRef.current.fontSize) return;
          pinchRef.current.update({ fontSize: size });
          Haptics.selectionAsync().catch(() => undefined);
          setToast(`${t('textSize')} ${FONT_SIZES.indexOf(size) + 1}/${FONT_SIZES.length}`);
        })
        .onEnd(() => {
          const seen = firstVisible.current;
          const list = pinchRef.current.items;
          if (pinchStart.current === pinchRef.current.fontSize || !seen || !list) return;
          const index = list.findIndex((it) => (it.kind === 'verse' && it.verse.verse === seen.verse) || (it.kind === 'para' && it.verses.some((v) => v.verse === seen.verse)));
          if (index < 0) return;
          pendingScroll.current = { index, viewPosition: 0 };
          const forChapter = shownKey.current;
          setTimeout(() => scrollToRow({ index, viewPosition: 0 }, forChapter), 80);
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  );

  // The marked parts of each verse on screen, kept per verse so a verse redraws only when its own marks change:
  // a verse whose ranges are as before keeps the same array.
  const lastVerseMarks = useRef(new Map<number, [number, number, HighlightColor][]>());
  const verseMarks = useMemo(() => {
    const out = new Map<number, [number, number, HighlightColor][]>();
    if (items && marks.length > 0) {
      const before = lastVerseMarks.current;
      for (const it of items) {
        for (const v of it.kind === 'verse' ? [it.verse] : it.kind === 'para' ? it.verses : []) {
          const ranges = markRanges(marks, translation, v.book, v.chapter, v.verse, v.text.length);
          if (ranges.length === 0) continue;
          const old = before.get(v.verse);
          out.set(v.verse, old && sameRanges(old, ranges) ? old : ranges);
        }
      }
    }
    lastVerseMarks.current = out;
    return out;
  }, [items, marks, translation]);

  // Marker mode. Each word is its own view; when a finger has been held still on one, every
  // word of the chapter is measured once, and the finger is matched against those boxes as
  // it moves. The list's scroll since then is added in, so near the top or bottom edge the
  // text scrolls on under the finger without measuring again.
  const bodyRef = useRef<View>(null);
  const wordSlots = useRef(new Map<string, WordSlot>());
  const registerWord = useCallback((key: string, slot: WordSlot | null) => {
    if (slot) wordSlots.current.set(key, slot);
    else wordSlots.current.delete(key);
  }, []);
  const scrollY = useRef(0);
  const contentHeight = useRef(0);
  const listHeight = useRef(0);

  // The tab bar stays in place while reading (it used to fold away on scrolling down, and
  // sometimes did not come back).
  const barHidden = false;
  // The chapter arrows float over the text, so they fade out while the text moves and come
  // back once it has stood still a moment, or at the chapter's end.
  const arrowFade = useRef(new Animated.Value(1)).current;
  const [arrowsAway, setArrowsAway] = useState(false);
  const arrowsAwayRef = useRef(false);
  const arrowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showArrows = useCallback(
    (show: boolean) => {
      if (arrowsAwayRef.current === !show) return;
      arrowsAwayRef.current = !show;
      setArrowsAway(!show);
      Animated.timing(arrowFade, { toValue: show ? 1 : 0, duration: show ? 200 : 120, useNativeDriver: true }).start();
    },
    [arrowFade],
  );
  useEffect(() => () => {
    if (arrowTimer.current) clearTimeout(arrowTimer.current);
  }, []);
  // The tab bar slides away while the text is read downward and comes back on any scroll
  // up, at the top or the end of the chapter, on a new chapter or a selected verse. It
  // floats over the text, which keeps its size (the old way folded the bar's height, and
  // the list jumped and the bar sometimes stayed away). With a screen reader on it stays.
  const barShown = useRef(new Animated.Value(1)).current;
  const [barAway, setBarAway] = useState(false);
  const barAwayRef = useRef(false);
  const travel = useRef(0);
  // Only the reader's own scrolling (a finger and its fling) moves the bar, not a jump to a verse.
  const fingerScroll = useRef(false);
  const [screenReader, setScreenReader] = useState(false);
  useEffect(() => {
    // The browser version (the screen check's) always answers yes; there it is taken as no.
    if (Platform.OS === 'web') return;
    AccessibilityInfo.isScreenReaderEnabled().then(setScreenReader).catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReader);
    return () => sub.remove();
  }, []);
  const showTabBar = useCallback(
    (show: boolean) => {
      travel.current = 0;
      if (barAwayRef.current === !show) return;
      barAwayRef.current = !show;
      setBarAway(!show);
      Animated.timing(barShown, { toValue: show ? 1 : 0, duration: show ? 200 : 240, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    },
    [barShown],
  );
  const barSlides = !!tabs && !screenReader;
  useEffect(() => {
    if (!barSlides) showTabBar(true);
  }, [barSlides, showTabBar]);
  const onListScroll = useCallback(
    (y: number) => {
      const delta = y - scrollY.current;
      const moved = Math.abs(delta);
      scrollY.current = y;
      if (moved < 2) return;
      if (barSlides && fingerScroll.current) {
        const end = contentHeight.current - listHeight.current - y < 48;
        if (y < 40 || end) showTabBar(true);
        else {
          // A little way in one direction before the bar moves: a jitter of the finger does not.
          travel.current = Math.sign(delta) === Math.sign(travel.current) ? travel.current + delta : delta;
          if (travel.current > 24) showTabBar(false);
          else if (travel.current < -30) showTabBar(true);
        }
      }
      if (arrowTimer.current) clearTimeout(arrowTimer.current);
      const atBottom = contentHeight.current - listHeight.current - y < 48;
      if (atBottom) {
        showArrows(true);
        return;
      }
      showArrows(false);
      arrowTimer.current = setTimeout(() => showArrows(true), 700);
    },
    [showArrows, barSlides, showTabBar],
  );
  type DragState = {
    boxes: WordBox[] | null;
    body: { x: number; y: number; height: number } | null;
    scrollAt: number;
    point: { x: number; y: number };
    anchor: WordBox | null;
    current: WordBox | null;
    ended: boolean;
  };
  const drag = useRef<DragState | null>(null);
  const autoScroll = useRef<ReturnType<typeof setInterval> | null>(null);
  const markRef = useRef({ markTool, marks, translation, position, update });
  markRef.current = { markTool, marks, translation, position, update };

  const measureWords = (): Promise<{ boxes: WordBox[]; body: { x: number; y: number; height: number } | null }> => {
    const { position: at } = markRef.current;
    const prefix = `${at.book}:${at.chapter}:`;
    const slots = [...wordSlots.current].filter(([key]) => key.startsWith(prefix)).map(([, slot]) => slot);
    const boxes: WordBox[] = [];
    let body: { x: number; y: number; height: number } | null = null;
    return new Promise((resolve) => {
      let left = slots.length + 1;
      // A view that has gone from the screen may never answer; settle with what has.
      const timer = setTimeout(() => resolve({ boxes, body }), 400);
      const done = () => {
        left -= 1;
        if (left === 0) {
          clearTimeout(timer);
          resolve({ boxes, body });
        }
      };
      if (bodyRef.current) {
        bodyRef.current.measureInWindow((x, y, _w, height) => {
          body = { x, y, height };
          done();
        });
      } else done();
      for (const slot of slots) {
        slot.view.measureInWindow((x, y, w, h) => {
          if (w > 0 && h > 0) boxes.push({ verse: slot.verse, start: slot.start, end: slot.end, left: x, top: y, right: x + w, bottom: y + h });
          done();
        });
      }
    });
  };

  // Match the finger to a word and show the stretch from the first word to it.
  const followFinger = (state: DragState) => {
    if (!state.boxes || !state.body) return;
    const x = state.body.x + state.point.x;
    const y = state.body.y + state.point.y + (scrollY.current - state.scrollAt);
    const hit = nearestWord(state.boxes, x, y);
    if (!hit || hit === state.current) return;
    if (!state.anchor) state.anchor = hit;
    state.current = hit;
    setSelection(spanOf(state.anchor, hit));
  };

  const stopAutoScroll = () => {
    if (autoScroll.current) clearInterval(autoScroll.current);
    autoScroll.current = null;
  };

  const finishMark = (state: DragState) => {
    stopAutoScroll();
    if (drag.current === state) drag.current = null;
    setSelection(null);
    setDragging(false);
    const { markTool: tool, marks: saved, translation: tr, position: at, update: save } = markRef.current;
    if (!tool || !state.anchor || !state.current) return;
    const { from, to } = spanOf(state.anchor, state.current);
    if (tool === 'erase') {
      const next = eraseMarks(saved, tr, at.book, at.chapter, from, to);
      if (next.length !== saved.length) save({ marks: next });
    } else {
      const now = Date.now();
      save({ marks: addMark(saved, { id: `${now}`, translation: tr, book: at.book, chapter: at.chapter, from, to, color: tool, added: now }) });
    }
    Haptics.selectionAsync().catch(() => undefined);
  };

  const markHandlers = useRef({
    start: (_x: number, _y: number) => undefined as void,
    move: (_x: number, _y: number) => undefined as void,
    end: () => undefined as void,
    cancel: () => undefined as void,
  });
  markHandlers.current = {
    start: (x, y) => {
      if (!markRef.current.markTool) return;
      const state: DragState = { boxes: null, body: null, scrollAt: scrollY.current, point: { x, y }, anchor: null, current: null, ended: false };
      drag.current = state;
      setDragging(true);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
      measureWords().then(({ boxes, body }) => {
        if (drag.current !== state) return;
        state.boxes = boxes;
        state.body = body;
        state.scrollAt = scrollY.current;
        followFinger(state);
        if (state.ended) finishMark(state);
      });
    },
    move: (x, y) => {
      const state = drag.current;
      if (!state) return;
      state.point = { x, y };
      followFinger(state);
      // Near the top or bottom of the text, scroll on while the finger stays there.
      const height = state.body?.height ?? 0;
      const speed = height > 0 ? (y < SCROLL_BAND ? -1 : y > height - SCROLL_BAND ? 1 : 0) : 0;
      if (speed === 0) {
        stopAutoScroll();
        return;
      }
      if (autoScroll.current) return;
      autoScroll.current = setInterval(() => {
        const now = drag.current;
        if (!now || !now.body) return stopAutoScroll();
        const dir = now.point.y < SCROLL_BAND ? -1 : now.point.y > now.body.height - SCROLL_BAND ? 1 : 0;
        const max = Math.max(0, contentHeight.current - now.body.height);
        const next = Math.min(max, Math.max(0, scrollY.current + dir * 14));
        if (dir === 0 || next === scrollY.current) return stopAutoScroll();
        scrollY.current = next;
        listRef.current?.scrollToOffset({ offset: next, animated: false });
        followFinger(now);
      }, 16);
    },
    end: () => {
      const state = drag.current;
      if (!state) return;
      if (!state.boxes) state.ended = true;
      else finishMark(state);
    },
    cancel: () => {
      const state = drag.current;
      if (!state || state.ended) return;
      state.anchor = null;
      finishMark(state);
    },
  };
  useEffect(() => stopAutoScroll, []);

  // Hold a word still, then drag to the last word to mark and let go. A finger that moves
  // before the hold is a scroll, as usual.
  const markPan = useMemo(
    () =>
      Gesture.Pan()
        .activateAfterLongPress(300)
        .maxPointers(1)
        .runOnJS(true)
        .onStart((e) => markHandlers.current.start(e.x, e.y))
        .onUpdate((e) => markHandlers.current.move(e.x, e.y))
        // A drag cut short (a second finger, a call coming in) marks nothing.
        .onEnd((_e, success) => (success ? markHandlers.current.end() : markHandlers.current.cancel())),
    [],
  );

  const gestures = useMemo(() => (marking ? Gesture.Simultaneous(markPan, pinch) : Gesture.Simultaneous(swipe, pinch)), [marking, markPan, swipe, pinch]);

  const startMarking = (from?: VerseRow) => {
    setActions(null);
    reading.stop();
    if (from) markFrom.current = from.verse;
    setMarkTool(lastMarkColor);
  };
  const chooseTool = (tool: HighlightColor | 'erase') => {
    if (tool !== 'erase') lastMarkColor = tool;
    setMarkTool(tool);
  };
  const stopMarking = () => {
    const state = drag.current;
    if (state) {
      state.anchor = null;
      finishMark(state);
    }
    setMarkTool(null);
  };
  // Android's back button while marking ends the marking, as Done does, instead of leaving the app.
  const stopMarkingRef = useRef(stopMarking);
  stopMarkingRef.current = stopMarking;
  useEffect(() => {
    if (!marking || !focused) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      stopMarkingRef.current();
      return true;
    });
    return () => sub.remove();
  }, [marking, focused]);

  // Cycle through the translations bundled in this edition, staying on the verse at the
  // top of the screen (which can have another number, or chapter, in the other translation).
  const native = nativeBible;
  // The four-language app has six Bibles: its pill opens a list instead of stepping through them.
  const [choosingBible, setChoosingBible] = useState(false);
  // The pill names a Bible by its short name (KJV, IRV, SV 1910), or an Indian Bible that is
  // its language's only one here by its language, in its own script (മലയാളം).
  const sameScript = (id: TranslationId) => edition.translations.filter((other) => translationInfo(other).script === translationInfo(id).script).length;
  const pillLabel = (id: TranslationId) => bibleLabel(id, sameScript(id));
  // The label's own letters decide its face: SV 1910 is in Latin letters, മലയാളം is not.
  const pillFont = (id: TranslationId) => scriptureFont(scriptOf(pillLabel(id)), false, true);
  // A Bible's full name (side by side, the list of Bibles) is in its own script.
  const nameFont = (id: TranslationId) => scriptureFont(translationInfo(id).script ?? null, false, true);
  const switchTranslation = async (next: TranslationId) => {
    if (next === translation) return;
    const seen = firstVisible.current;
    let target: Ref | null = null;
    if (seen && seen.key === chapterKey) {
      target = await mapRef(db, translation, next, { book: position.book, chapter: position.chapter, verse: seen.verse }).catch(() => null);
    }
    // On verse 1 the new Bible opens at the top, with the book's About link (and any note) above it.
    scrollTarget.current = target ? (target.verse === 1 ? { flash: false } : { verse: target.verse, flash: false }) : null;
    if (target && (target.book !== position.book || target.chapter !== position.chapter)) {
      // The chapter counts as shown once it has loaded (as any new chapter does), so the old
      // chapter's rows are not taken for it meanwhile, and Recent and the notes are updated.
      moveTo(target, { translation: next });
    } else {
      update({ translation: next });
    }
  };
  const originalLanguage = (v: { book: number }) => (v.book <= 39 ? t('hebrew') : t('greek'));
  // Side by side shows both Bibles: the one open on the left (it is the one read aloud,
  // and stays open when the phone is turned back), the other beside it, as chosen from the
  // right-hand heading (kept one for English Bibles and one for Indian ones).
  const besideTranslation: TranslationId = besideBible(edition, translation, settings);
  const [choosingBeside, setChoosingBeside] = useState(false);
  // The Bibles in groups, as both lists show them: the Malayalam and Tamil apps put their own
  // language first, the four-language app the English ones.
  const bibleGroups = (): [string, TranslationId[]][] =>
    (
      (edition.id === 'ml' || edition.id === 'ta'
        ? [
            [LANGUAGE_WORD[edition.translations.find((id) => !isEnglish(id)) ?? ''] ?? t('indianBibles'), edition.translations.filter((id) => !isEnglish(id))],
            [t('englishBibles'), edition.translations.filter(isEnglish)],
          ]
        : [
            [t('englishBibles'), edition.translations.filter(isEnglish)],
            [t('indianBibles'), edition.translations.filter((id) => !isEnglish(id))],
          ]) as [string, TranslationId[]][]
    ).filter(([, ids]) => ids.length);
  // ⇄: the right-hand Bible becomes the one open, and the one open goes beside it.
  const swapSides = () => {
    const main = translation;
    const other = besideTranslation;
    update(besideSlot(other) === 'english' ? { besideEnglish: main } : { besideIndian: main });
    switchTranslation(other);
  };
  // The other Bible's verses beside each verse of the chapter, with the chapter they belong to.
  const [beside, setBeside] = useState<{ key: string; verses: Map<number, VerseRow[]> } | null>(null);
  const besideKey = `${translation}:${besideTranslation}:${chapterKey}`;
  useEffect(() => {
    if (!sideBySide || !items) return;
    let cancelled = false;
    const verses = items.flatMap((it) => (it.kind === 'verse' ? [it.verse.verse] : []));
    getBeside(db, translation, besideTranslation, position.book, position.chapter, verses)
      .then((map) => {
        if (!cancelled) setBeside({ key: besideKey, verses: map });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideBySide, items, besideKey]);
  const besideVerses = sideBySide && beside?.key === besideKey ? beside.verses : null;

  // Words tapped in this reader carry its translation, so it marks only its own word.
  const handleWord = useCallback(
    (pick: WordPick) => {
      if (!tipSeen) update({ tipSeen: true });
      onWord(pick.at ? { ...pick, at: { ...pick.at, translation } } : pick);
    },
    [tipSeen, update, onWord, translation],
  );

  const bookmarkKey = (v: VerseRow) => `${v.book}:${v.chapter}:${v.verse}`;
  const bookmarked = useMemo(() => new Set(bookmarks.map((b) => `${b.book}:${b.chapter}:${b.verse}`)), [bookmarks]);

  const verseForClipboard = (v: VerseRow) => shareText(books, v, translation, flattenVerse(shownText(v.text, manglishOn)), manglishOn);

  const copyVerse = async (v: VerseRow) => {
    setActions(null);
    await Clipboard.setStringAsync(verseForClipboard(v));
    setToast(t('copied'));
  };
  // A verse goes on a page as its reference, which the page shows with the verse text.
  const addToPage = (v: VerseRow, pageId: string | null) => {
    setToNotebook(null);
    const line = formatRef(books, v, translation);
    if (pageId) {
      notebook.append(pageId, line);
      const p = notebook.pages.find((x) => x.id === pageId);
      setToast(t('addedToPage', { title: p ? pageName(p, t('untitled')) : t('notebook') }));
    } else {
      onOpenNotePage(notebook.create(`${line}\n`), true);
    }
  };
  const shareVerse = async (v: VerseRow) => {
    setActions(null);
    afterSheet(() => Share.share({ message: verseForClipboard(v) }).catch(() => undefined));
  };
  const toggleBookmark = (v: VerseRow) => {
    setActions(null);
    const key = bookmarkKey(v);
    if (bookmarked.has(key)) {
      const removed = bookmarks.filter((b) => `${b.book}:${b.chapter}:${b.verse}` === key);
      update({ bookmarks: bookmarks.filter((b) => `${b.book}:${b.chapter}:${b.verse}` !== key) });
      setToast(t('bookmarkRemoved'), () => {
        const now = latestSettings.current.bookmarks;
        if (!now.some((b) => `${b.book}:${b.chapter}:${b.verse}` === key)) update({ bookmarks: [...now, ...removed] });
      });
    } else {
      update({ bookmarks: [...bookmarks, { book: v.book, chapter: v.chapter, verse: v.verse, translation, added: Date.now() }] });
      confirmHaptic();
      setToast(t('bookmarked'));
    }
  };

  const openActions = (v: VerseRow) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    setActions(v);
    // The verse menu found without being told of it: its hint is not shown.
    if (!settings.hintVerseSeen) update({ hintVerseSeen: true });
  };
  const confirmHaptic = () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);

  // Tapping a verse number selects the verse (tapping more numbers adds theirs), and a bar
  // in place of the tabs copies, shares, highlights or bookmarks them together, adds a note
  // to one, or opens one's whole menu (More). Holding a verse still opens that menu at once.
  const [selected, setSelected] = useState<VerseRow[]>([]);
  const [selectColours, setSelectColours] = useState(false);
  const selecting = selected.length > 0;
  const selectedSet = useMemo(() => new Set(selected.map((v) => v.verse)), [selected]);
  const clearSelection = useCallback(() => {
    setSelected([]);
    setSelectColours(false);
  }, []);
  const toggleSelected = (v: VerseRow) => {
    Haptics.selectionAsync().catch(() => undefined);
    setSelectColours(false);
    setSelected((now) => (now.some((x) => x.verse === v.verse) ? now.filter((x) => x.verse !== v.verse) : [...now, v].sort((a, b) => a.verse - b.verse)));
    // The verse's menu found without being told of it: its hint is not shown.
    if (!settings.hintVerseSeen) update({ hintVerseSeen: true });
  };
  // The tab bar comes back with a new chapter or Bible, and when verses are selected or deselected.
  useEffect(() => {
    showTabBar(true);
  }, [chapterKey, translation, selecting, marking, showTabBar]);
  // A new chapter or Bible, or marking, starts without a selection.
  useEffect(() => {
    clearSelection();
  }, [chapterKey, translation, marking, clearSelection]);
  // Android's back button ends the selection first.
  useEffect(() => {
    if (!selecting || !focused) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      clearSelection();
      return true;
    });
    return () => sub.remove();
  }, [selecting, focused, clearSelection]);
  /** The selection as one reference: John 1:3, John 1:3–5, or John 1:3, 5–6. */
  const selectionRef = (verses: VerseRow[]) => {
    const runs: [number, number][] = [];
    for (const v of verses) {
      const last = runs[runs.length - 1];
      if (last && v.verse === last[1] + 1) last[1] = v.verse;
      else runs.push([v.verse, v.verse]);
    }
    const first = formatRef(books, verses[0], translation);
    const head = first.slice(0, first.length - String(verses[0].verse).length);
    return head + runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ');
  };
  /** The selected verses' words, each after its number, then their reference and Bible. */
  const selectionText = () => {
    if (selected.length === 1) return verseForClipboard(selected[0]);
    const body = selected.map((v) => `${v.verse} ${flattenVerse(shownText(v.text, manglishOn, !v.continues))}`).join(' ');
    return `${body}\n— ${shareRef(selectionRef(selected), translation, manglishOn)}`;
  };
  const copySelection = async () => {
    const text = selectionText();
    clearSelection();
    await Clipboard.setStringAsync(text);
    setToast(t('copied'));
  };
  const shareSelection = () => {
    const text = selectionText();
    clearSelection();
    Share.share({ message: text }).catch(() => undefined);
  };
  const highlightSelection = (color: HighlightColor | null) => {
    const keys = selected.map(bookmarkKey);
    const before = Object.fromEntries(keys.map((k) => [k, highlights[k]]));
    const next = { ...highlights };
    for (const k of keys) {
      if (color) next[k] = color;
      else delete next[k];
    }
    clearSelection();
    update({ highlights: next });
    confirmHaptic();
    setToast(color ? t('highlighted') : t('highlightRemoved'), () => {
      const now = { ...latestSettings.current.highlights };
      for (const k of keys) {
        if (before[k]) now[k] = before[k]!;
        else delete now[k];
      }
      update({ highlights: now });
    });
  };
  // Bookmark: each verse its own bookmark, as one verse at a time would be; when all are
  // bookmarked already, the same button takes them off.
  const bookmarkSelection = () => {
    const keys = new Set(selected.map(bookmarkKey));
    const allMarked = selected.every((v) => bookmarked.has(bookmarkKey(v)));
    clearSelection();
    if (allMarked) {
      const removed = bookmarks.filter((b) => keys.has(`${b.book}:${b.chapter}:${b.verse}`));
      update({ bookmarks: bookmarks.filter((b) => !keys.has(`${b.book}:${b.chapter}:${b.verse}`)) });
      setToast(t('bookmarkRemoved'), () => update({ bookmarks: [...latestSettings.current.bookmarks.filter((b) => !keys.has(`${b.book}:${b.chapter}:${b.verse}`)), ...removed] }));
      return;
    }
    const added = selected.filter((v) => !bookmarked.has(bookmarkKey(v))).map((v) => ({ book: v.book, chapter: v.chapter, verse: v.verse, translation, added: Date.now() }));
    update({ bookmarks: [...bookmarks, ...added] });
    confirmHaptic();
    setToast(t('bookmarked'));
  };
  const allSelectedBookmarked = selecting && selected.every((v) => bookmarked.has(bookmarkKey(v)));

  const setHighlight = (v: VerseRow, color: HighlightColor | null) => {
    setActions(null);
    const key = bookmarkKey(v);
    const before = highlights[key];
    const next = { ...highlights };
    if (color) next[key] = color;
    else delete next[key];
    update({ highlights: next });
    confirmHaptic();
    if (color || !before) setToast(t('highlighted'));
    else setToast(t('highlightRemoved'), () => update({ highlights: { ...latestSettings.current.highlights, [key]: before } }));
  };

  const openNote = (v: VerseRow) => {
    setActions(null);
    setNoteEditor({ verse: v, text: userNotes[bookmarkKey(v)] ?? '' });
  };
  // The notes with the one being written put in (or taken out, when its text is cleared).
  const notesWith = (editor: { verse: VerseRow; text: string }) => {
    const next = { ...userNotes };
    const text = editor.text.trim();
    if (text) next[bookmarkKey(editor.verse)] = text;
    else delete next[bookmarkKey(editor.verse)];
    return next;
  };
  const noteChanged = (editor: { verse: VerseRow; text: string }) => editor.text.trim() !== (userNotes[bookmarkKey(editor.verse)] ?? '');
  // Saving says so with an undo that puts the note back as it was (or takes a new one out),
  // so an edit or a delete can be taken back.
  const saveNote = (editor = noteEditor) => {
    if (!editor) return;
    const text = editor.text.trim();
    const key = bookmarkKey(editor.verse);
    const before = userNotes[key];
    update({ notes: notesWith(editor) });
    setNoteEditor(null);
    confirmHaptic();
    setToast(text ? t('noteSaved') : t('noteRemoved'), () => {
      const notes = { ...latestSettings.current.notes };
      if (before) notes[key] = before;
      else delete notes[key];
      update({ notes });
    });
  };
  // Closing the note any other way (outside, back, a swipe down) keeps what was typed, as
  // Save does; a note left as it was just closes.
  const closeNote = () => {
    if (noteEditor && noteChanged(noteEditor)) saveNote();
    else setNoteEditor(null);
  };
  // Leaving the app with a note open writes it at once (Android may close the app without
  // another word); the note stays open for when the reader comes back.
  const noteState = useRef({ noteEditor, noteChanged, notesWith, commit });
  noteState.current = { noteEditor, noteChanged, notesWith, commit };
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      const { noteEditor: editor, noteChanged: changed, notesWith: withNote, commit: save } = noteState.current;
      if (state === 'active' || !editor || !changed(editor)) return;
      save({ notes: withNote(editor) });
    });
    return () => sub.remove();
  }, []);

  const scriptFont = scriptureFont(shownScript(translation, settings.manglish), settings.serif) ?? theme.font;

  const toggleExpanded = useCallback((verse: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(verse)) next.delete(verse);
      else next.add(verse);
      return next;
    });
  }, []);

  // Rows call back into the reader through this ref, so their callbacks never change and
  // a memoised row redraws only when its own verse's state does.
  const rowActions = useRef<RowActions>(null as unknown as RowActions);
  rowActions.current = {
    word: handleWord,
    actions: (v) => openActions(v),
    select: (v) => toggleSelected(v),
    note: (v, n) => setNote({ verse: v, note: n }),
    userNote: (v) => openNote(v),
    toggle: toggleExpanded,
  };
  const onRowWord = useCallback((pick: WordPick) => rowActions.current.word(pick), []);
  const wordTap = study ? onRowWord : undefined;

  const renderRow = useCallback(
    ({ item }: { item: Item }) => {
      if (item.kind === 'heading') {
        return (
          <Text
            accessibilityRole="header"
            allowFontScaling={false}
            style={[styles.heading, { color: theme.muted, fontSize: fontSize - 3, fontFamily: scriptFont }, !!shownScript(translation, settings.manglish) && styles.headingMalayalam]}
          >
            {shownText(item.text, manglishOn)}
          </Text>
        );
      }
      if (item.kind === 'para') {
        return (
          <Text allowFontScaling={false} style={[styles.para, { fontSize, lineHeight: textLineHeight(fontSize, shownLineHeight(translation, settings.manglish)), color: theme.text, fontFamily: scriptFont }]}>
            {item.verses.map((v, i) => {
              const color = highlights[bookmarkKey(v)];
              return (
                <React.Fragment key={v.verse}>
                  {i > 0 ? ' ' : null}
                  <ParaVerse
                    verse={v}
                    fontSize={fontSize}
                    onWord={wordTap}
                    actions={rowActions}
                    numberLabel={t('verseActions', { n: v.verse })}
                    notes={notes.get(v.verse)}
                    underline={underlineWords}
                    flash={flash === v.verse || readingVerse === v.verse}
                    bookmarked={bookmarked.has(bookmarkKey(v))}
                    highlightColor={color ? theme.marks[color] : undefined}
                    marks={verseMarks.get(v.verse)}
                    hasNote={bookmarkKey(v) in userNotes}
                    translation={translation}
                    selected={selectedSet.has(v.verse)}
                  />
                </React.Fragment>
              );
            })}
          </Text>
        );
      }
      const v = item.verse;
      const flashing = flash === v.verse || readingVerse === v.verse;
      const marked = bookmarked.has(bookmarkKey(v));
      const mark = highlights[bookmarkKey(v)];
      if (marking && !v.omitted) {
        // Only the part of the selection inside this verse, so other verses keep their props.
        const inVerse =
          selection && v.verse >= selection.from.verse && v.verse <= selection.to.verse
            ? ([v.verse === selection.from.verse ? selection.from.offset : 0, v.verse === selection.to.verse ? selection.to.offset : v.text.length] as [number, number])
            : null;
        return (
          <View style={[styles.verse, verseGap(fontSize), marked && [styles.verseBookmarked, { borderLeftColor: theme.accent }], mark ? { backgroundColor: theme.marks[mark] } : null]}>
            <MarkableVerse
              verse={v}
              fontSize={fontSize}
              lineHeight={textLineHeight(fontSize, shownLineHeight(translation, settings.manglish))}
              font={scriptFont}
              theme={theme}
              marks={verseMarks.get(v.verse) ?? NO_MARKS}
              selection={inVerse}
              selectionColor={markTool === 'erase' || !markTool ? theme.border : theme.marks[markTool]}
              selectionText={markTool === 'erase' || !markTool ? theme.text : theme.markText}
              highlighted={!!mark}
              manglish={manglishOn}
              register={registerWord}
            />
          </View>
        );
      }
      const isExpanded = expanded.has(v.verse);
      // Side by side, the Hebrew or Greek words run under both columns, for every verse.
      const showOriginal = interlinear && (sideBySide || interlinearMode === 'all' || isExpanded);
      const verseRow = (
        <ReaderVerse
          verse={v}
          fontSize={fontSize}
          lineHeight={textLineHeight(fontSize, shownLineHeight(translation, settings.manglish))}
          theme={theme}
          translation={translation}
          interlinear={interlinear && !sideBySide}
          tapMode={interlinear && !sideBySide && interlinearMode === 'tap'}
          expanded={isExpanded}
          words={showOriginal && !sideBySide ? originalWords?.get(v.verse) : undefined}
          flashing={flashing}
          marked={marked}
          markColor={mark ? theme.marks[mark] : undefined}
          hasNote={bookmarkKey(v) in userNotes}
          notes={notes.get(v.verse)}
          underlineWords={underlineWords}
          marks={verseMarks.get(v.verse)}
          showTranslit={showTranslit}
          hideCantillation={hideCantillation}
          numberLabel={t('verseActions', { n: v.verse })}
          tapLabel={`${v.verse}, ${t('tapVerseNumber', { lang: originalLanguage(v) })}`}
          onWord={wordTap}
          actions={rowActions}
          selected={selectedSet.has(v.verse)}
        />
      );
      if (!sideBySide) return verseRow;
      // The other Bible beside the verse, and the Hebrew or Greek words across both columns.
      const english = besideVerses?.get(v.verse) ?? [];
      const words = showOriginal ? originalWords?.get(v.verse) : undefined;
      return (
        <View style={[styles.pair, { borderBottomColor: theme.border }]}>
          <View style={styles.pairRow}>
            <View style={styles.pairColumn}>{verseRow}</View>
            <View style={[styles.pairColumn, styles.pairRight, mark ? { backgroundColor: theme.marks[mark] } : null, flashing && { backgroundColor: theme.highlight }]}>
              {english.map((e) => (
                <VerseText
                  appSized
                  key={`${e.book}:${e.chapter}:${e.verse}`}
                  verse={e}
                  fontSize={fontSize}
                  onWord={wordTap}
                  onLongPress={() => rowActions.current.actions(v)}
                  underline={underlineWords && !interlinear}
                  onHighlight={!!mark && !flashing}
                  selectionTranslation={besideTranslation}
                  withChapter={e.chapter !== v.chapter}
                />
              ))}
            </View>
          </View>
          {words && words.length > 0 ? (
            <InterlinearVerse appSized words={words} hebrew={v.book <= 39} fontSize={fontSize} onWord={onRowWord} showTranslit={showTranslit} hideCantillation={hideCantillation} />
          ) : null}
        </View>
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sideBySide, besideVerses, theme, fontSize, wordTap, onRowWord, underlineWords, flash, readingVerse, interlinear, interlinearMode, expanded, originalWords, notes, bookmarked, highlights, userNotes, showTranslit, hideCantillation, translation, t, scriptFont, verseMarks, marking, markTool, selection, registerWord, selectedSet],
  );

  const readingActive = reading.active;
  const onScrollBeginDrag = useCallback(() => {
    fingerScroll.current = true;
    if (readingActive) setFollowing(false);
  }, [readingActive]);
  // The finger's scrolling ends when it lets go, or after the fling it gave, when that stops.
  // (A touch marks it too: the browser version never reports the start of a drag.)
  const flinging = useRef(false);
  const fingerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onTouchStart = useCallback(() => {
    if (fingerTimer.current) clearTimeout(fingerTimer.current);
    fingerScroll.current = true;
  }, []);
  const onTouchEnd = useCallback(() => {
    if (fingerTimer.current) clearTimeout(fingerTimer.current);
    fingerTimer.current = setTimeout(() => {
      if (!flinging.current) fingerScroll.current = false;
    }, 150);
  }, []);
  const onScrollEndDrag = useCallback(() => onTouchEnd(), [onTouchEnd]);
  const onMomentumScrollBegin = useCallback(() => {
    flinging.current = true;
  }, []);
  const onMomentumScrollEnd = useCallback(() => {
    flinging.current = false;
    fingerScroll.current = false;
  }, []);
  useEffect(() => () => {
    if (fingerTimer.current) clearTimeout(fingerTimer.current);
  }, []);
  // The list's own props stay the same objects between renders, so a change elsewhere on
  // the screen (the tab bar, a toast, a sheet) does not redraw the rows.
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => onListScroll(e.nativeEvent.contentOffset.y), [onListScroll]);
  const onListLayout = useCallback((e: LayoutChangeEvent) => {
    listHeight.current = e.nativeEvent.layout.height;
  }, []);
  const onContentSizeChange = useCallback((_w: number, h: number) => {
    contentHeight.current = h;
  }, []);
  // The cards above the text follow the reader's size, a little smaller, with room for
  // Malayalam, Tamil and Hindi vowel signs.
  const cardSize = Math.max(15, Math.min(fontSize - 3, 26));
  const cardText = { fontSize: cardSize, lineHeight: Math.round(cardSize * (languageScript(settings.language) ? 1.6 : 1.4)) };
  const listHeader = useMemo(
    () => (
      <>
        {tipSeen ? null : (
          <View style={[styles.tip, { backgroundColor: theme.accentSoft, borderColor: theme.border }]}>
            <Text style={[styles.tipText, cardText, { color: theme.text }]}>{translationInfo(translation).tagged ? t('tip') : t('tipNoTags')}</Text>
            <View style={styles.tipButtons}>
              <Pressable onPress={onOpenHowTo} accessibilityRole="button" style={styles.tipButton}>
                <Text style={[styles.tipDismiss, { color: theme.accent }]}>{t('howTo')}</Text>
              </Pressable>
              <Pressable onPress={() => update({ tipSeen: true })} accessibilityRole="button" style={styles.tipButton}>
                <Text style={[styles.tipDismiss, { color: theme.accent }]}>{t('gotIt')}</Text>
              </Pressable>
            </View>
          </View>
        )}
        {/* Once, when the Hindi opens: its words are not linked yet. */}
        {tipSeen && !marking && translation === 'HIN' && !hindiNoteSeen ? (
          <View style={[styles.tip, { backgroundColor: theme.accentSoft, borderColor: theme.border }]}>
            <Text style={[styles.tipText, cardText, { color: theme.text }]}>{t('hindiNote')}</Text>
            <View style={styles.tipButtons}>
              <Pressable onPress={() => update({ hindiNoteSeen: true })} accessibilityRole="button" style={styles.tipButton}>
                <Text style={[styles.tipDismiss, { color: theme.accent }]}>{t('gotIt')}</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        {/* After a fortnight with the app, once: an invitation to write to us. */}
        {tipSeen && !marking && feedbackCardDue(feedbackDue, Date.now()) ? (
          <View style={[styles.tip, { backgroundColor: theme.accentSoft, borderColor: theme.border }]}>
            <Text style={[styles.tipText, cardText, { color: theme.text }]}>{t('feedbackCard')}</Text>
            <View style={styles.tipButtons}>
              <Pressable onPress={() => update({ feedbackDue: feedbackLater(Date.now()) })} accessibilityRole="button" style={styles.tipButton}>
                <Text style={[styles.tipDismiss, { color: theme.accent }]}>{t('feedbackNotNow')}</Text>
              </Pressable>
              <Pressable onPress={() => update({ feedbackDue: FEEDBACK_NEVER })} accessibilityRole="button" style={styles.tipButton}>
                <Text style={[styles.tipDismiss, { color: theme.accent }]}>{t('feedbackNever')}</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  update({ feedbackDue: FEEDBACK_NEVER });
                  writeToUs();
                }}
                accessibilityRole="button"
                style={[styles.tipButton, styles.tipMain, { backgroundColor: theme.accent }]}
              >
                <Text style={[styles.tipDismiss, { color: theme.onAccent }]}>{t('feedback')}</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        {!marking && interlinear && interlinearMode === 'tap' ? (
          <Text style={[styles.modeHint, { color: theme.muted }]}>{t('tapVerseNumber', { lang: book?.testament === 'OT' ? t('hebrew') : t('greek') })}</Text>
        ) : null}
      </>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tipSeen, feedbackDue, hindiNoteSeen, writeToUs, theme, translation, t, update, marking, cardSize, cardText.lineHeight, sideBySide, besideTranslation, settings.language, interlinear, interlinearMode, book?.testament, position.chapter, position.book, books, settings.serif, onOpenIntro, study, onOpenHowTo],
  );
  const onScrollToIndexFailed = useCallback((info: { index: number; averageItemLength: number }) => {
    // The row is not measured yet: get near it, then retry with the same placement.
    const pending = pendingScroll.current;
    if (!pending || pending.index !== info.index) return;
    listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
    if (retryTimer.current) clearTimeout(retryTimer.current);
    const forChapter = shownKey.current;
    retryTimer.current = setTimeout(() => scrollToRow(pending, forChapter), 120);
  }, [scrollToRow]);

  const title = useMemo(() => `${bookName(books, position.book, translation)} ${position.chapter}`, [books, position, translation]);
  // With the tab bar, it keeps the space for the phone's navigation bar.
  const bottomInset = tabs ? 0 : insets.bottom;
  // On a tablet the chapter row and the player keep to the reading width, under the text.
  const barSide = Math.max(0, (windowWidth - (sideBySide ? SIDE_BY_SIDE_MAX_WIDTH : MAX_CONTENT_WIDTH)) / 2);
  // On the tab bar as drawn: 40 points high on a phone on its side, else 64. With the old
  // fixed 64 the fade ended above a sideways screen's last line, which showed at full
  // strength under it and was cut by the bar.
  const barHeight = tabBarHeight(windowHeight);
  // The tab bar also takes the strip of the phone's own navigation (the home indicator or
  // gesture bar), so with the bar the arrows and the fade stand above both.
  const arrowBottom = (tabs && !barHidden ? insets.bottom + barHeight : bottomInset) + 6;
  // The bar floats over the text: the text keeps room under its end, so its last verse
  // scrolls clear of the bar (none while the selection's or the marking bar stands instead).
  const barRoom = tabs && !selecting && !marking ? { paddingBottom: barHeight + insets.bottom } : null;
  const barSlide = barShown.interpolate({ inputRange: [0, 1], outputRange: [barHeight + insets.bottom + 2, 0] });
  // One psalm is "Psalm 23" in the title, though the book is Psalms.
  const fullBookName = bookName(books, position.book, translation);
  const titleBookName = fullBookName === 'Psalms' ? 'Psalm' : fullBookName;
  const atStart = position.book === books[0]?.id && position.chapter === 1;
  const atEnd = position.book === books[books.length - 1]?.id && position.chapter === book?.chapters;
  swipeEnds.current = { atStart, atEnd };
  // The chapter a swipe leads to, named at the edge it comes in from.
  const swipeTarget = swipeTo ? neighbour(books, position.book, position.chapter, swipeTo) : null;
  const swipeLabel = swipeTarget ? `${shortBookName(swipeTarget.book, translation) || bookName(books, swipeTarget.book, translation)} ${swipeTarget.chapter}` : '';

  // The verse the second hint points at is wrapped, so its place on screen can be found.
  const renderItem = useCallback(
    (info: { item: Item }) => {
      const row = renderRow(info);
      return info.item.key === hintKey ? (
        <View ref={verseSpot} collapsable={false}>
          {row}
        </View>
      ) : (
        row
      );
    },
    [renderRow, hintKey],
  );

  return (
    <View ref={rootRef} collapsable={false} onLayout={(e) => setArea({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })} style={[styles.screen, { backgroundColor: theme.bg }]}>
      <Header
        onBack={onBack}
        backLabel={backLabel}
        maxWidth={sideBySide ? SIDE_BY_SIDE_MAX_WIDTH : undefined}
        center={
          // The passage (book and chapter) and, under it, the Bible by its full name: each
          // opens its list. Side by side the two Bibles stand beside the passage instead,
          // with ⇄ between them.
          <ReaderTitle
            name={titleBookName}
            short={shortBookName(position.book, translation)}
            chapter={position.chapter}
            script={translationInfo(translation).script ?? null}
            onPress={() => setPicking(true)}
            spotRef={titleSpot}
            accessibilityLabel={t('choosePassage', { title })}
            bible={
              sideBySide
                ? undefined
                : {
                    full: bibleName(settings.language, translation),
                    short: pillLabel(translation),
                    font: nameFont(translation),
                    shortFont: pillFont(translation),
                    onPress: () => setChoosingBible(true),
                    label: `${t('chooseBible')}: ${translationName(settings.language, translation)}`,
                  }
            }
            trailing={
              sideBySide ? (
                <BiblePair
                  left={{ full: bibleName(settings.language, translation), short: pillLabel(translation), font: nameFont(translation), shortFont: pillFont(translation) }}
                  right={{ full: bibleName(settings.language, besideTranslation), short: pillLabel(besideTranslation), font: nameFont(besideTranslation), shortFont: pillFont(besideTranslation) }}
                  room={windowWidth * 0.5}
                  onLeft={() => setChoosingBible(true)}
                  onRight={() => setChoosingBeside(true)}
                  onSwap={swapSides}
                  leftLabel={`${t('chooseBible')}: ${translationName(settings.language, translation)}`}
                  rightLabel={`${t('chooseSecondBible')}: ${bibleName(settings.language, besideTranslation)}`}
                  swapLabel={t('swapBibles')}
                />
              ) : undefined
            }
          />
        }
        right={
          <>
            {/* The book's introduction (also above the chapter numbers in the passage list). */}
            {study && !marking ? (
              <View testID="about-book">
                <HeaderIconButton icon="info" onPress={() => onOpenIntro(position.book)} accessibilityLabel={translate(translationInfo(translation).script ?? 'en', 'aboutBookNamed', { book: bookName(books, position.book, translation) })} />
              </View>
            ) : null}
            <HeaderIconButton icon="search" onPress={onOpenSearch} accessibilityLabel={t('search')} />
            <HeaderIconButton icon="settings" onPress={onOpenSettings} accessibilityLabel={t('settings')} />
          </>
        }
      />
      {keepAwake || (reading.active && reading.playing) ? <KeepAwake /> : null}
      <GestureDetector gesture={gestures}>
        <View style={styles.body} ref={bodyRef} collapsable={false}>
        <Animated.View style={[styles.body, { transform: [{ translateX: swipeX }] }]}>
      {loadFailed ? (
        <View style={styles.failed}>
          <Text style={[styles.failedText, { color: theme.muted }]}>{t('loadFailed')}</Text>
          <Pressable onPress={() => setAttempt((n) => n + 1)} accessibilityRole="button" hitSlop={8} style={styles.failedButton}>
            <Text style={[styles.nav, { color: theme.accent }]}>{t('tryAgain')}</Text>
          </Pressable>
        </View>
      ) : !items ? (
        <ActivityIndicator style={styles.loading} color={theme.accent} accessibilityLabel={t('loading')} />
      ) : (
        <FlatList
          ref={listRef}
          data={items}
          keyExtractor={itemKey}
          renderItem={renderItem}
          contentContainerStyle={[styles.list, sideBySide && styles.listWide, fontSize >= 26 && styles.listBig, barRoom]}
          scrollEnabled={!dragging}
          onScroll={onScroll}
          onScrollBeginDrag={onScrollBeginDrag}
          onScrollEndDrag={onScrollEndDrag}
          onMomentumScrollBegin={onMomentumScrollBegin}
          onMomentumScrollEnd={onMomentumScrollEnd}
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          onLayout={onListLayout}
          scrollEventThrottle={16}
          onContentSizeChange={onContentSizeChange}
          initialNumToRender={20}
          viewabilityConfig={viewability}
          onViewableItemsChanged={onViewableItemsChanged}
          ListHeaderComponent={listHeader}
          onScrollToIndexFailed={onScrollToIndexFailed}
          ListFooterComponent={LIST_FOOTER}
        />
      )}
        </Animated.View>
        {swipeTo && swipeTarget ? (
          <View
            pointerEvents="none"
            style={[styles.swipeLabel, swipeTo === 1 ? { right: 12 } : { left: 12 }, { backgroundColor: theme.accent }]}
          >
            {swipeTo === -1 ? <Icon name="chevron_left" size={18} color={theme.onAccent} /> : null}
            <Text style={[styles.swipeLabelText, { color: theme.onAccent, fontFamily: scriptureFont(scriptOf(swipeLabel), false) ?? theme.font }]}>{swipeLabel}</Text>
            {swipeTo === 1 ? <Icon name="chevron_right" size={18} color={theme.onAccent} /> : null}
          </View>
        ) : null}
        </View>
      </GestureDetector>
      {marking ? (
        <View style={[styles.markBar, { paddingBottom: bottomInset + 8, borderTopColor: theme.border, backgroundColor: theme.bg }]}>
          <Text style={[styles.markHint, { color: theme.muted }]}>{markTool === 'erase' ? t('eraseHint') : t('markHint')}</Text>
          <View style={styles.markRow}>
            <View style={styles.markTools}>
              {HIGHLIGHT_COLORS.map((c) => (
                <Pressable
                  key={c}
                  onPress={() => chooseTool(c)}
                  accessibilityRole="button"
                  accessibilityLabel={`${t('highlight')} ${t(COLOUR_NAMES[c])}`}
                  accessibilityState={{ selected: markTool === c }}
                  hitSlop={4}
                  style={[
                    styles.markSwatch,
                    { backgroundColor: theme.marks[c], borderColor: markTool === c ? theme.accent : theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)' },
                    markTool === c && styles.markSwatchChosen,
                  ]}
                >
                  {markTool === c ? <Icon name="check" size={18} color={theme.markText} /> : null}
                </Pressable>
              ))}
              <Pressable
                onPress={() => chooseTool('erase')}
                accessibilityRole="button"
                accessibilityLabel={t('eraser')}
                accessibilityState={{ selected: markTool === 'erase' }}
                hitSlop={4}
                style={[
                  styles.markSwatch,
                  { borderColor: markTool === 'erase' ? theme.accent : theme.border, backgroundColor: markTool === 'erase' ? theme.accentSoft : 'transparent' },
                  markTool === 'erase' && styles.markSwatchChosen,
                ]}
              >
                <Icon name="ink_eraser" size={20} color={markTool === 'erase' ? theme.accent : theme.muted} />
              </Pressable>
            </View>
            <Pressable onPress={stopMarking} accessibilityRole="button" style={({ pressed }) => [styles.markDone, { backgroundColor: theme.accent, opacity: pressed ? 0.7 : 1 }]}>
              <Text style={[styles.markDoneText, { color: theme.onAccent }]}>{t('markDone')}</Text>
            </Pressable>
          </View>
        </View>
      ) : reading.active ? (
        <View style={[styles.playerBar, { paddingBottom: bottomInset + 8, paddingHorizontal: 10 + barSide, borderTopColor: theme.border, backgroundColor: theme.bg }]}>
          {!following ? (
            <Pressable
              onPress={() => setFollowing(true)}
              accessibilityRole="button"
              style={({ pressed }) => [styles.backToReading, { backgroundColor: theme.accent, opacity: pressed ? 0.8 : 1 }]}
            >
              <Text style={[styles.backToReadingText, { color: theme.onAccent }]}>{t('backToReading')}</Text>
            </Pressable>
          ) : null}
          <View style={styles.playerRow}>
            <Text numberOfLines={1} style={[styles.playerRef, { color: theme.muted }]}>
              {`${shortBookName(position.book, translation)} ${position.chapter}${readingVerse ? `:${readingVerse}` : ''}`}
            </Text>
            <IconButton name="skip_previous" onPress={() => reading.step(-1)} accessibilityLabel={t('previousVerse')} color={theme.text} />
            <Pressable
              onPress={reading.playing ? reading.pause : reading.resume}
              accessibilityRole="button"
              accessibilityLabel={reading.playing ? t('pauseReading') : t('resumeReading')}
              style={({ pressed }) => [styles.playButton, { backgroundColor: theme.accent, opacity: pressed ? 0.8 : 1 }]}
            >
              <Icon name={reading.playing ? 'pause' : 'play_arrow'} size={30} color={theme.onAccent} />
            </Pressable>
            <IconButton name="skip_next" onPress={() => reading.step(1)} accessibilityLabel={t('nextVerse')} color={theme.text} />
            <Pressable
              onPress={cycleSpeed}
              accessibilityRole="button"
              accessibilityLabel={`${t('readingSpeed')} ${settings.readSpeed}×`}
              hitSlop={6}
              style={[styles.speedChip, { borderColor: theme.border }]}
            >
              <Text style={[styles.speedText, { color: theme.text }]}>{settings.readSpeed}×</Text>
            </Pressable>
            <IconButton name="close" onPress={reading.stop} accessibilityLabel={t('stopReading')} color={theme.muted} />
          </View>
        </View>
      ) : (
        // Chapters turn by swipe; two round arrows at the corners of the text for people who
        // don't swipe. They float over the text, above the tab bar, and step aside while it
        // scrolls (onListScroll).
        <>
          {/* The text fades into the edge it stops at: the tab bar, or with no bar (a reader
              opened from a list) the very bottom of the screen, home indicator strip and all. */}
          {/* The fade moves with the bar: with the bar away, the text runs to the screen's edge. */}
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { transform: [{ translateY: barSlide }] }]}>
            <LinearGradient
              colors={[`${theme.bg}00`, theme.bg, theme.bg]}
              locations={[0, tabs && !barHidden ? 1 : 40 / (40 + bottomInset), 1]}
              pointerEvents="none"
              style={[styles.fade, tabs && !barHidden ? { bottom: arrowBottom - 6 } : { bottom: 0, height: 40 + bottomInset }]}
            />
          </Animated.View>
          {selecting ? null : (
            <Animated.View pointerEvents={arrowsAway || barAway ? 'none' : 'box-none'} style={[StyleSheet.absoluteFill, { opacity: Animated.multiply(arrowFade, barShown) }]}>
              <ChapterArrow icon="chevron_left" onPress={() => go(-1)} disabled={atStart} accessibilityLabel={t('previousChapter')} style={{ left: 10 + barSide, bottom: arrowBottom }} />
              <ChapterArrow icon="chevron_right" onPress={() => go(1)} disabled={atEnd} accessibilityLabel={t('nextChapter')} style={{ right: 10 + barSide, bottom: arrowBottom }} />
            </Animated.View>
          )}
        </>
      )}

      {selecting && !marking ? (
        // The selected verses' bar, in the tabs' place: what is done to verses most often,
        // or (Highlight) the colours; More opens one verse's whole menu.
        <View style={[styles.selectBar, { paddingBottom: insets.bottom + 10, paddingHorizontal: 12 + barSide, borderTopColor: theme.border, backgroundColor: theme.card }]}>
          <View style={styles.selectHead}>
            {selectColours ? (
              <Pressable onPress={() => setSelectColours(false)} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('back')} style={styles.selectBack}>
                <Icon name="arrow_back" size={22} color={theme.text} />
              </Pressable>
            ) : null}
            <Text style={[styles.selectTitle, { color: theme.text, fontFamily: scriptureFont(scriptOf(selectionRef(selected)), false, true) ?? theme.font }]} numberOfLines={1}>
              {selectionRef(selected)}
            </Text>
            <Text style={[styles.selectCount, { color: theme.muted }]} numberOfLines={1}>
              {selected.length === 1 ? t('selectedOne') : t('selectedMany', { n: selected.length })}
            </Text>
            <View style={styles.flex} />
            <Pressable onPress={clearSelection} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('clearSelection')}>
              <Icon name="close" size={24} color={theme.text} />
            </Pressable>
          </View>
          {selectColours ? (
            <View style={styles.swatchRow}>
              {HIGHLIGHT_COLORS.map((c) => (
                <Pressable
                  key={c}
                  onPress={() => highlightSelection(c)}
                  accessibilityRole="button"
                  accessibilityLabel={`${t('highlight')} ${t(COLOUR_NAMES[c])}`}
                  hitSlop={6}
                  style={[styles.swatch, { backgroundColor: theme.marks[c], borderColor: theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)' }]}
                />
              ))}
              <Pressable
                onPress={() => highlightSelection(null)}
                disabled={!selected.some((v) => highlights[bookmarkKey(v)])}
                accessibilityRole="button"
                accessibilityLabel={t('noHighlight')}
                hitSlop={6}
                style={[styles.swatch, { borderColor: theme.border, opacity: selected.some((v) => highlights[bookmarkKey(v)]) ? 1 : 0.4 }]}
              >
                <Icon name="format_color_reset" size={20} color={theme.muted} />
              </Pressable>
            </View>
          ) : (
            <View style={styles.selectActions}>
              <SelectAction icon="content_copy" label={t('actCopy')} onPress={copySelection} />
              <SelectAction icon="share" label={t('actShare')} onPress={shareSelection} />
              <SelectAction icon="ink_highlighter" label={t('highlight')} onPress={() => setSelectColours(true)} />
              <SelectAction icon={allSelectedBookmarked ? 'bookmark_fill' : 'bookmark_add'} label={allSelectedBookmarked ? t('actBookmarked') : t('actBookmark')} onPress={bookmarkSelection} />
              {/* A note and the whole menu are one verse's: with several selected, they wait. */}
              <SelectAction
                icon="edit_note"
                label={t('actNote')}
                disabled={selected.length !== 1}
                onPress={() => {
                  const v = selected[0];
                  clearSelection();
                  openNote(v);
                }}
              />
              <SelectAction
                icon="more_horiz"
                label={t('actMore')}
                disabled={selected.length !== 1}
                onPress={() => {
                  const v = selected[0];
                  clearSelection();
                  openActions(v);
                }}
              />
            </View>
          )}
        </View>
      ) : tabs ? (
        <TabBar current="Reader" hidden={barHidden || marking} slide={barShown} away={barAway} />
      ) : null}

      {toastState ? (
        <View
          style={[styles.toast, { backgroundColor: theme.text, bottom: insets.bottom + 70 + (tabs && !barHidden && !marking ? barHeight : 0) }]}
          pointerEvents={toastState.undo ? 'box-none' : 'none'}
        >
          <Text style={[styles.toastText, { color: theme.bg }]}>{toastState.text}</Text>
          {toastState.undo ? (
            <Pressable
              onPress={() => {
                toastState.undo?.();
                setToast(null);
              }}
              accessibilityRole="button" hitSlop={8} style={styles.toastAction}>
              <Text style={[styles.toastText, styles.toastActionText, { color: theme.bg }]}>{t('undo')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <SimpleSheet
        visible={!!note}
        title={note ? `${formatRef(books, note.verse, translation)} · ${note.note.kind === 'x' ? t('crossReference') : t('footnote')} ${noteLetter(note.note.n)}` : ''}
        onClose={() => setNote(null)}
      >
        {note ? <Text style={[styles.noteText, { color: theme.text }]}>{note.note.text}</Text> : null}
      </SimpleSheet>

      {/* The Bible in the right-hand column on a wide screen: any but the one open. */}
      <SimpleSheet visible={choosingBeside} title={t('besideTitle', { name: bibleName(settings.language, translation) })} onClose={() => setChoosingBeside(false)}>
        {bibleGroups()
          .map(([heading, ids]) => [heading, ids.filter((id) => id !== translation)] as [string, TranslationId[]])
          .filter(([, ids]) => ids.length)
          .map(([heading, ids]) => (
            <View key={heading}>
              <Text style={[styles.sheetGroup, { color: theme.accent }]} accessibilityRole="header">
                {heading}
              </Text>
              {ids.map((id) => (
                <SheetAction
                  key={id}
                  icon={id === besideTranslation ? 'check' : 'menu_book'}
                  selected={id === besideTranslation}
                  label={NATIVE_BIBLE_NAME[id] ?? translationName(settings.language, id)}
                  labelFont={nameFont(id) ? scriptureFont(translationInfo(id).script ?? null, false) : undefined}
                  detail={isEnglish(id) ? id : edition.id === 'all' ? `${LANGUAGE_IN_ENGLISH[id]} · ${englishName(id)}` : englishName(id)}
                  onPress={() => {
                    setChoosingBeside(false);
                    update(besideSlot(translation) === 'english' ? { besideEnglish: id } : { besideIndian: id });
                  }}
                />
              ))}
            </View>
          ))}
      </SimpleSheet>
      <SimpleSheet visible={choosingBible} title={t('chooseBible')} onClose={() => setChoosingBible(false)}>
        {/* The Malayalam and Tamil apps put their own Bible first, under its language's name; the
            four-language app puts the English ones first. Each Bible under its own name, with no
            word repeated below it: the English ones by their abbreviation, an Indian one by its
            English name (and, in the four-language app, its language in English). */}
        {bibleGroups().map(([heading, ids]) => (
            <View key={heading}>
              {edition.translations.length > ids.length ? (
                <Text style={[styles.sheetGroup, { color: theme.accent }]} accessibilityRole="header">
                  {heading}
                </Text>
              ) : null}
              {ids.map((id) => (
                <SheetAction
                  key={id}
                  icon={id === translation ? 'check' : 'menu_book'}
                  selected={id === translation}
                  label={NATIVE_BIBLE_NAME[id] ?? translationName(settings.language, id)}
                  labelFont={nameFont(id) ? scriptureFont(translationInfo(id).script ?? null, false) : undefined}
                  detail={isEnglish(id) ? id : edition.id === 'all' ? `${LANGUAGE_IN_ENGLISH[id]} · ${englishName(id)}` : englishName(id)}
                  onPress={() => {
                    setChoosingBible(false);
                    switchTranslation(id);
                  }}
                />
              ))}
            </View>
          ))}
        {/* The Hebrew or Greek under each verse: the same switch as in Settings. */}
        {study ? (
          <Pressable
            onPress={() => update({ interlinear: !interlinearSetting })}
            android_ripple={{ color: theme.accentSoft }}
            accessibilityRole="switch"
            accessibilityState={{ checked: interlinear }}
            accessibilityLabel={t('showInterlinear')}
            style={[styles.sheetSwitch, { borderTopColor: theme.border }]}
          >
            <View style={styles.sheetSwitchTexts}>
              <Text style={[styles.sheetSwitchTitle, { color: theme.text }]}>{t('showInterlinear')}</Text>
              <Text style={[styles.sheetSwitchDetail, { color: theme.muted }]}>{t('showInterlinearDetail')}</Text>
            </View>
            <AppSwitch value={interlinear} onValueChange={(v) => update({ interlinear: v })} />
          </Pressable>
        ) : null}
      </SimpleSheet>
      <SimpleSheet visible={!!actions} title={actions ? formatRef(books, actions, translation) : ''} onClose={() => setActions(null)} openedAtEnd={study && studyOpen}>
        {actions ? (
          <>
            <Text style={[styles.actionsPreview, { color: theme.muted, fontFamily: scriptFont }]} numberOfLines={1}>
              {flattenVerse(shownText(actions.text, manglishOn))}
            </Text>
            <View style={styles.actionButtons}>
              <ActionButton icon="content_copy" label={t('actCopy')} onPress={() => copyVerse(actions)} />
              <ActionButton icon="share" label={t('actShare')} onPress={() => shareVerse(actions)} />
              {bookmarked.has(bookmarkKey(actions)) ? (
                <ActionButton icon="bookmark_fill" label={t('actBookmarked')} onPress={() => toggleBookmark(actions)} accessibilityLabel={t('removeBookmark')} />
              ) : (
                <ActionButton icon="bookmark_add" label={t('actBookmark')} onPress={() => toggleBookmark(actions)} />
              )}
              <ActionButton icon="edit_note" label={t('actNote')} onPress={() => openNote(actions)} accessibilityLabel={bookmarkKey(actions) in userNotes ? t('editNote') : t('addNote')} />
            </View>
            {bookmarkKey(actions) in userNotes ? (
              <Pressable onPress={() => openNote(actions)} accessibilityRole="button" accessibilityLabel={t('editNote')} style={[styles.notePreview, { backgroundColor: theme.accentSoft }]}>
                <Icon name="sticky_note_2" size={20} color={theme.accent} />
                <Text style={[styles.notePreviewText, { color: theme.text }]} numberOfLines={3}>
                  {userNotes[bookmarkKey(actions)]}
                </Text>
              </Pressable>
            ) : null}
            <Text style={[styles.swatchLabel, { color: theme.muted }]}>{t('highlight')}</Text>
            <View style={styles.swatchRow}>
              {HIGHLIGHT_COLORS.map((c) => {
                const chosen = highlights[bookmarkKey(actions)] === c;
                return (
                  <Pressable
                    key={c}
                    onPress={() => setHighlight(actions, c)}
                    accessibilityRole="button"
                    accessibilityLabel={`${t('highlight')} ${t(COLOUR_NAMES[c])}`}
                    accessibilityState={{ selected: chosen }}
                    hitSlop={6}
                    style={[styles.swatch, { backgroundColor: theme.marks[c], borderColor: theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)' }]}
                  >
                    {chosen ? <Icon name="check" size={20} color={theme.markText} /> : null}
                  </Pressable>
                );
              })}
              <Pressable
                onPress={() => setHighlight(actions, null)}
                disabled={!highlights[bookmarkKey(actions)]}
                accessibilityRole="button"
                accessibilityLabel={t('noHighlight')}
                hitSlop={6}
                style={[styles.swatch, { borderColor: theme.border, opacity: highlights[bookmarkKey(actions)] ? 1 : 0.4 }]}
              >
                <Icon name="format_color_reset" size={20} color={theme.muted} />
              </Pressable>
            </View>
            <View style={[styles.actionsDivider, { backgroundColor: theme.border }]} />
            {/* One line a row; what each does is read by TalkBack (hint), not shown. */}
            <SheetAction
              icon="image"
              label={t('shareAsCard')}
              hint={t('shareAsCardDetail')}
              onPress={() => {
                setActions(null);
                onOpenCard({ book: actions.book, chapter: actions.chapter, verse: actions.verse }, translation);
              }}
            />
            <SheetAction
              icon="note_add"
              label={t('addToNotebook')}
              hint={t('addToNotebookDetail')}
              onPress={() => {
                setActions(null);
                setToNotebook(actions);
              }}
            />
            <SheetAction icon="volume_up" label={t('readFromHere')} hint={t('readFromHereDetail')} onPress={() => startReading(actions.verse)} />
            <SheetAction icon="ink_highlighter" label={t('markText')} hint={t('markTextDetail')} onPress={() => startMarking(actions)} />
            {/* The study tools behind one row, opened in place; it stays as the reader left it. */}
            {study ? (
              <SheetAction
                icon="menu_book"
                label={t('studyVerse')}
                detail={studyOpen ? undefined : t('studyVerseDetail')}
                detailLines={1}
                expanded={studyOpen}
                onPress={() => {
                  setStudyOpen(!studyOpen);
                  AccessibilityInfo.announceForAccessibility(t(studyOpen ? 'studyVerseClosed' : 'studyVerseOpen'));
                }}
              />
            ) : null}
            {study && studyOpen ? (
              <>
                <SheetAction
                  inner
                  icon="compare_arrows"
                  label={t('compare')}
                  hint={t('compareDetail', { lang: originalLanguage(actions) })}
                  onPress={() => {
                    setActions(null);
                    setCompare({ book: actions.book, chapter: actions.chapter, verse: actions.verse });
                  }}
                />
                {actions.tags ? (
                  <SheetAction
                    inner
                    icon="translate"
                    label={t('wordsInVerse')}
                    hint={t('wordsInVerseDetail')}
                    onPress={() => {
                      setActions(null);
                      setWordsFor(actions);
                    }}
                  />
                ) : null}
                {/* Shown once their counts are known; last, so their coming moves nothing under them. */}
                {crossCount && crossCount.key === bookmarkKey(actions) && crossCount.n > 0 ? (
                  <SheetAction inner icon="link" label={t('crossReferences')} count={crossCount.n} hint={t('crossReferencesDetail', { n: crossCount.n })} onPress={() => openCross(actions, 'crossrefs')} />
                ) : null}
                {crossCount && crossCount.key === bookmarkKey(actions) && crossCount.parallels > 0 ? (
                  <SheetAction inner icon="view_column" label={t('parallelPassages')} count={crossCount.parallels} hint={t('parallelPassagesDetail', { n: crossCount.parallels })} onPress={() => openCross(actions, 'parallels')} />
                ) : null}
              </>
            ) : null}
          </>
        ) : null}
      </SimpleSheet>

      <SimpleSheet visible={!!cross} title={cross ? `${formatRef(books, cross.verse, translation)} · ${t(cross.kind === 'parallels' ? 'parallelPassages' : 'crossReferences')}` : ''} onClose={() => setCross(null)}>
        {cross ? (
          <View>
            {cross.list === null ? <Text style={[styles.crossLoading, { color: theme.muted }]}>…</Text> : null}
            {(cross.list ?? []).map((c) => {
              const label =
                formatRef(books, c.start, translation) +
                (c.end.chapter !== c.start.chapter ? `–${c.end.chapter}:${c.end.verse}` : c.end.verse !== c.start.verse ? `–${c.end.verse}` : '');
              return (
                <Pressable
                  key={label}
                  onPress={() => {
                    const from = formatRef(books, cross.verse, translation);
                    setCross(null);
                    onOpenRef(c.start, from);
                  }}
                  android_ripple={{ color: theme.accentSoft }}
                  accessibilityRole="link"
                  style={({ pressed }) => [styles.crossRow, { borderBottomColor: theme.border, backgroundColor: pressed ? theme.accentSoft : 'transparent' }]}
                >
                  <Text allowFontScaling={false} style={[styles.crossRef, { color: theme.accent, fontSize: Math.max(15, fontSize - 3) }, !!scriptOf(label) && { fontFamily: scriptureFont(scriptOf(label), settings.serif, true), fontWeight: 'normal' }]}>{label}</Text>
                  {c.verses.length ? (
                    <Text allowFontScaling={false} style={{ color: theme.text, fontSize: Math.max(15, fontSize - 3), lineHeight: textLineHeight(Math.max(15, fontSize - 3), shownLineHeight(translation, settings.manglish)), fontFamily: scriptFont }} numberOfLines={4}>
                      {c.verses.map((v) => flattenVerse(shownText(v.text, manglishOn, !v.continues))).join(' ')}
                    </Text>
                  ) : null}
                  {c.more > 0 ? <Text style={[styles.crossMore, { color: theme.muted }]}>{t('moreVerses', { n: c.more })}</Text> : null}
                </Pressable>
              );
            })}
            {cross.list ? <Text style={[styles.crossSource, { color: theme.muted }]}>{t(cross.kind === 'parallels' ? 'parallelPassagesSource' : 'crossReferencesSource')}</Text> : null}
          </View>
        ) : null}
      </SimpleSheet>

      <PassagePicker
        visible={picking}
        books={books}
        translation={translation}
        current={{ book: position.book, chapter: position.chapter }}
        lastChapters={lastChapters}
        onPick={(b, c) => {
          setPicking(false);
          scrollTarget.current = { flash: false };
          moveTo({ book: b, chapter: c });
        }}
        onClose={() => setPicking(false)}
      />

      <SimpleSheet visible={!!toNotebook} title={toNotebook ? `${t('choosePage')} · ${formatRef(books, toNotebook, translation)}` : ''} onClose={() => setToNotebook(null)}>
        {toNotebook ? (
          <>
            <SheetAction icon="add" label={t('newPage')} onPress={() => addToPage(toNotebook, null)} />
            {notebook.pages.filter((p) => !p.ink).map((p) => (
              <SheetAction key={p.id} icon="note_stack" label={pageName(p, t('untitled'))} onPress={() => addToPage(toNotebook, p.id)} />
            ))}
          </>
        ) : null}
      </SimpleSheet>

      <SimpleSheet visible={!!noteEditor} title={noteEditor ? `${t('note')} · ${formatRef(books, noteEditor.verse, translation)}` : ''} onClose={closeNote}>
        {noteEditor ? (
          <View>
            <Text style={[styles.noteVerse, { color: theme.muted, fontFamily: scriptFont }]} numberOfLines={4}>
              {flattenVerse(shownText(noteEditor.verse.text, manglishOn))}
            </Text>
            <TextInput
              value={noteEditor.text}
              onChangeText={(text) => setNoteEditor({ ...noteEditor, text })}
              placeholder={t('notePlaceholder')}
              placeholderTextColor={theme.muted}
              multiline
              autoFocus
              style={[styles.noteInput, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bg }]}
            />
            <View style={styles.noteButtons}>
              {userNotes[bookmarkKey(noteEditor.verse)] ? (
                <Pressable onPress={() => saveNote({ ...noteEditor, text: '' })} hitSlop={8} accessibilityRole="button">
                  <Text style={[styles.noteDelete, { color: theme.muted }]}>{t('delete')}</Text>
                </Pressable>
              ) : (
                <View />
              )}
              <Pressable onPress={() => saveNote()} style={[styles.noteSave, { backgroundColor: theme.accent }]} accessibilityRole="button">
                <Text style={[styles.noteSaveText, { color: theme.onAccent }]}>{t('save')}</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </SimpleSheet>

      <SimpleSheet visible={!!wordsFor} title={wordsFor ? `${t('wordsInVerse')} · ${formatRef(books, wordsFor, translation)}` : ''} onClose={() => setWordsFor(null)}>
        {wordsFor
          ? parseSegments(wordsFor)
              .filter((seg) => seg.strongs)
              .map((seg, i) => (
                <Pressable
                  android_ripple={{ color: theme.accentSoft }}
                  key={i}
                  onPress={() => {
                    setWordsFor(null);
                    handleWord({ strongs: seg.strongs!, word: seg.text, choices: seg.choices });
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.wordRow, { borderBottomColor: theme.border, opacity: pressed ? 0.6 : 1 }]}
                >
                  <Text style={[styles.wordRowText, { color: theme.text }]}>{seg.text}</Text>
                  <Text style={[styles.wordRowId, { color: theme.muted }]}>{(seg.choices ?? [seg.strongs]).join(' + ')}</Text>
                </Pressable>
              ))
          : null}
      </SimpleSheet>

      <CompareSheet target={compare} translation={translation} books={books} onClose={() => setCompare(null)} onWord={handleWord} />
      {hint && spot !== undefined && area.width > 0 ? (
        <Hint
          spot={spot}
          area={area}
          title={t(hint === 'title' ? 'hintTitleTitle' : 'hintVerseTitle')}
          text={t(hint === 'title' ? 'hintTitleText' : 'hintVerseText')}
          onDone={() => update(hint === 'title' ? { hintTitleSeen: true } : { hintVerseSeen: true })}
        />
      ) : null}
    </View>
  );
}

/** A chapter arrow: a round, see-through button at an end of the bottom row. */
function ChapterArrow({ icon, onPress, disabled, accessibilityLabel, style }: { icon: IconName; onPress: () => void; disabled?: boolean; accessibilityLabel: string; style: ViewStyle }) {
  const theme = useTheme();
  if (disabled) return null;
  return (
    <Pressable
      android_ripple={{ color: theme.accentSoft, borderless: true }}
      onPress={onPress}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      // A round button of the card colour with a thin edge, the arrow in the accent colour:
      // easy to find in light and dark, and the words under it stay hidden, not overprinted.
      style={({ pressed }) => [styles.arrow, style, { backgroundColor: pressed ? theme.accentSoft : theme.card, borderColor: theme.dark ? theme.muted : theme.border }]}
    >
      <Icon name={icon} size={26} color={theme.accent} />
    </Pressable>
  );
}

/**
 * The reader's title: book name and chapter, opening the book list. The full name is used
 * when it fits beside the buttons, else the short one (2. തിമൊഥെയൊസ് → 2 തിമൊ), and the
 * chapter number is its own text, so it is never cut off even when the name has to be.
 * When even the short name does not fit (a narrow phone, or large system text), the
 * letters shrink to fit, down to MIN_TITLE_SCALE of their size, and on the narrowest
 * screens the drop-down arrow is left out.
 */
function ReaderTitle({ name, short, chapter, script, trailing, bible, onPress, accessibilityLabel, spotRef }: { name: string; short: string; chapter: number; script: Script | null; trailing?: React.ReactNode; bible?: BibleLine; onPress: () => void; accessibilityLabel: string; spotRef?: React.Ref<View> }) {
  const theme = useTheme();
  // The Bible under the title: its full name, or its short one where that does not fit.
  const [bibleWidth, setBibleWidth] = useState(0);
  const [roomAll, setRoomAll] = useState(0);
  const bibleShort = !!bible && roomAll > 0 && bibleWidth > 0 && bibleWidth + BIBLE_ARROW > roomAll;
  const [trailingWidth, setTrailingWidth] = useState(0);
  const [fullWidth, setFullWidth] = useState(0);
  const [shortWidth, setShortWidth] = useState(0);
  // The name's room: what is left after the control beside it (the Bible drop-down).
  const room = roomAll - trailingWidth;
  const measured = room > 0 && fullWidth > 0;
  // The full name shrinks a little (to FULL_NAME_SCALE) before the short name takes over.
  const useShort = !!short && measured && fullWidth * FULL_NAME_SCALE > room - ARROW_WIDTH;
  const needed = useShort ? shortWidth : fullWidth;
  // On the narrowest screens the drop-down arrow gives up its room before the name is cut.
  const showArrow = !measured || needed * MIN_TITLE_SCALE <= room - ARROW_WIDTH - 2;
  const avail = showArrow ? room - ARROW_WIDTH : room;
  // A couple of pixels' margin, so rounding never leaves the name a hair too wide.
  const scale = measured && needed > avail && needed > 0 ? Math.max(MIN_TITLE_SCALE, Math.floor(((avail - 2) / needed) * 100) / 100) : 1;
  const baseSize = script ? 20 : 22;
  const fontStyle = [styles.title, { color: theme.text }, !!script && { fontFamily: scriptureFont(script, false, true), fontWeight: 'normal' as const, fontSize: 20 }];
  // Both pieces get the same line height, so a shrunk name stays level with its number.
  const shownStyle = [fontStyle, scale < 1 && { fontSize: baseSize * scale, lineHeight: Math.round(baseSize * 1.5) }];
  return (
    <View ref={spotRef} collapsable={false} style={styles.titleRoom} onLayout={(e) => setRoomAll(e.nativeEvent.layout.width)}>
      {/* The full and short titles laid out off screen, to see which fits. */}
      <View style={styles.titleMeasure} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={fontStyle} maxFontSizeMultiplier={HEADER_MAX_FONT_SCALE} onLayout={(e) => setFullWidth(e.nativeEvent.layout.width)}>
          {`${name} ${chapter}`}
        </Text>
      </View>
      {short ? (
        <View style={styles.titleMeasure} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text style={fontStyle} maxFontSizeMultiplier={HEADER_MAX_FONT_SCALE} onLayout={(e) => setShortWidth(e.nativeEvent.layout.width)}>
            {`${short} ${chapter}`}
          </Text>
        </View>
      ) : null}
      <View style={styles.titleRow}>
        <Pressable onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel={accessibilityLabel} style={[styles.titleButton, !!bible && styles.titleButtonStacked]}>
          <Text numberOfLines={1} maxFontSizeMultiplier={HEADER_MAX_FONT_SCALE} style={[shownStyle, styles.titleName]}>
            {useShort ? short : name}
          </Text>
          <Text maxFontSizeMultiplier={HEADER_MAX_FONT_SCALE} style={shownStyle}>
            {` ${chapter}`}
          </Text>
          {showArrow ? <Icon name="arrow_drop_down" color={theme.accent} /> : null}
        </Pressable>
        {trailing ? <View onLayout={(e) => setTrailingWidth(e.nativeEvent.layout.width)}>{trailing}</View> : null}
      </View>
      {bible ? (
        <>
          <View style={styles.titleMeasure} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Text maxFontSizeMultiplier={HEADER_MAX_FONT_SCALE} style={[styles.bibleLineText, bible.font ? { fontFamily: bible.font, fontWeight: 'normal' } : null]} onLayout={(e) => setBibleWidth(e.nativeEvent.layout.width)}>
              {bible.full}
            </Text>
          </View>
          <Pressable
            onPress={bible.onPress}
            hitSlop={{ top: 4, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel={bible.label}
            style={({ pressed }) => [styles.bibleLine, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={HEADER_MAX_FONT_SCALE}
              style={[styles.bibleLineText, { color: theme.accent }, (bibleShort ? bible.shortFont : bible.font) ? { fontFamily: bibleShort ? bible.shortFont : bible.font, fontWeight: 'normal' } : null]}
            >
              {bibleShort ? bible.short : bible.full}
            </Text>
            <Icon name="arrow_drop_down" size={18} color={theme.accent} />
          </Pressable>
        </>
      ) : null}
    </View>
  );
}

/** The Bible named under the reader's title, opening the list of Bibles. */
interface BibleLine { full: string; short: string; font?: string; shortFont?: string; onPress: () => void; label: string }
// The drop-down arrow beside the Bible's name, and a little room.
const BIBLE_ARROW = 22;

interface PairSide { full: string; short: string; font?: string; shortFont?: string }

/**
 * Side by side, in the top bar: the Bible on the left and the one on the right, each opening
 * its list, with ⇄ between them. By their full names when both fit in `room`, else by their
 * short ones (SV 1910 · BSB).
 */
function BiblePair({ left, right, room, onLeft, onRight, onSwap, leftLabel, rightLabel, swapLabel }: { left: PairSide; right: PairSide; room: number; onLeft: () => void; onRight: () => void; onSwap: () => void; leftLabel: string; rightLabel: string; swapLabel: string }) {
  const theme = useTheme();
  const [fullWidth, setFullWidth] = useState(0);
  // The two names, the arrows, the chips' padding and ⇄.
  const useShort = fullWidth > 0 && fullWidth + PAIR_CHROME > room;
  const chooser = (side: PairSide, onPress: () => void, label: string) => {
    const font = useShort ? side.shortFont : side.font;
    return (
      <Pressable
        onPress={onPress}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => [styles.pairChooser, { borderColor: theme.border, backgroundColor: pressed ? theme.accentSoft : theme.card }]}
      >
        <Text numberOfLines={1} maxFontSizeMultiplier={HEADER_MAX_FONT_SCALE} style={[styles.pairHead, styles.pairChooserText, { color: theme.accent }, font ? { fontFamily: font, fontWeight: 'normal' } : null]}>
          {useShort ? side.short : side.full}
        </Text>
        <Icon name="arrow_drop_down" size={20} color={theme.accent} />
      </Pressable>
    );
  };
  return (
    <View style={styles.pairBar}>
      {/* Both full names laid out off screen, to see whether they fit. */}
      <View style={styles.titleMeasure} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={styles.pairMeasure} onLayout={(e) => setFullWidth(e.nativeEvent.layout.width)}>
          <Text maxFontSizeMultiplier={HEADER_MAX_FONT_SCALE} style={[styles.pairHead, left.font ? { fontFamily: left.font, fontWeight: 'normal' } : null]}>{left.full}</Text>
          <Text maxFontSizeMultiplier={HEADER_MAX_FONT_SCALE} style={[styles.pairHead, right.font ? { fontFamily: right.font, fontWeight: 'normal' } : null]}>{right.full}</Text>
        </View>
      </View>
      {chooser(left, onLeft, leftLabel)}
      <Pressable
        onPress={onSwap}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={swapLabel}
        style={({ pressed }) => [styles.pairSwap, { borderColor: theme.border, backgroundColor: pressed ? theme.accentSoft : theme.card }]}
      >
        <Icon name="swap_horiz" size={20} color={theme.accent} />
      </Pressable>
      {chooser(right, onRight, rightLabel)}
    </View>
  );
}

// Room the pair takes besides the two names: two arrows, the chips' padding and borders, ⇄
// and the gaps.
const PAIR_CHROME = 2 * (20 + 16) + 34 + 3 * 10;

const MIN_TITLE_SCALE = 0.6;
const FULL_NAME_SCALE = 0.85;
const ARROW_WIDTH = 28;

const NO_MARKS: [number, number, HighlightColor][] = [];
const itemKey = (it: Item) => it.key;
const LIST_FOOTER = <View style={{ height: 56 }} />;

/**
 * Room under a verse beyond its own padding. From size 17 up the lines open out, so the gap
 * between verses grows with the text, to stay clearly larger than the gap between lines
 * (21 -> 5, 30 -> 16).
 */
function verseGap(fontSize: number): { marginBottom: number } | null {
  const gap = Math.round(Math.max(0, fontSize - 17) * 1.2);
  return gap > 0 ? { marginBottom: gap } : null;
}

function sameRanges(a: [number, number, HighlightColor][], b: [number, number, HighlightColor][]): boolean {
  return a.length === b.length && a.every((r, i) => r[0] === b[i][0] && r[1] === b[i][1] && r[2] === b[i][2]);
}

/** What a verse row calls back into the reader. */
interface RowActions {
  word: (pick: WordPick) => void;
  actions: (v: VerseRow) => void;
  select: (v: VerseRow) => void;
  note: (v: VerseRow, n: Note) => void;
  userNote: (v: VerseRow) => void;
  toggle: (verse: number) => void;
}

/** One verse's callbacks, the same while the verse is. */
function useVerseCallbacks(v: VerseRow, actions: React.RefObject<RowActions>) {
  return useMemo(
    () => ({
      openActions: () => actions.current.actions(v),
      select: () => actions.current.select(v),
      openNote: (n: Note) => actions.current.note(v, n),
      openUserNote: () => actions.current.userNote(v),
      toggle: () => actions.current.toggle(v.verse),
    }),
    [v, actions],
  );
}

/** A verse inside a paragraph. */
const ParaVerse = memo(function ParaVerse({
  verse: v,
  fontSize,
  onWord,
  actions,
  numberLabel,
  notes,
  underline,
  flash,
  bookmarked,
  highlightColor,
  marks,
  hasNote,
  translation,
  selected,
}: {
  verse: VerseRow;
  fontSize: number;
  /** Absent in the plain reader, where words are not tapped. */
  onWord?: (pick: WordPick) => void;
  actions: React.RefObject<RowActions>;
  numberLabel: string;
  notes: Note[] | undefined;
  underline: boolean;
  flash: boolean;
  bookmarked: boolean;
  highlightColor: string | undefined;
  marks: [number, number, HighlightColor][] | undefined;
  hasNote: boolean;
  translation: TranslationId;
  selected: boolean;
}) {
  const cb = useVerseCallbacks(v, actions);
  return (
    <VerseText
                  appSized
      verse={v}
      fontSize={fontSize}
      onWord={onWord}
      onLongPress={cb.openActions}
      onNumberPress={cb.select}
      numberLabel={numberLabel}
      selected={selected}
      notes={notes}
      onNote={cb.openNote}
      underline={underline}
      flash={flash}
      bookmarked={bookmarked}
      highlightColor={highlightColor}
      marks={marks}
      hasNote={hasNote}
      onNotePress={cb.openUserNote}
      selectionTranslation={translation}
    />
  );
});

/** A verse on its own row, with its Hebrew or Greek words when they are shown. */
const ReaderVerse = memo(function ReaderVerse({
  verse: v,
  fontSize,
  lineHeight,
  theme,
  translation,
  interlinear,
  tapMode,
  expanded,
  words,
  flashing,
  marked,
  markColor,
  hasNote,
  notes,
  underlineWords,
  marks,
  showTranslit,
  hideCantillation,
  numberLabel,
  tapLabel,
  onWord,
  actions,
  selected,
}: {
  verse: VerseRow;
  fontSize: number;
  lineHeight: number;
  theme: Theme;
  translation: TranslationId;
  interlinear: boolean;
  tapMode: boolean;
  expanded: boolean;
  words: OriginalWord[] | undefined;
  flashing: boolean;
  marked: boolean;
  markColor: string | undefined;
  hasNote: boolean;
  notes: Note[] | undefined;
  underlineWords: boolean;
  marks: [number, number, HighlightColor][] | undefined;
  showTranslit: boolean;
  hideCantillation: boolean;
  numberLabel: string;
  tapLabel: string;
  onWord?: (pick: WordPick) => void;
  actions: React.RefObject<RowActions>;
  selected: boolean;
}) {
  const cb = useVerseCallbacks(v, actions);
  // While a verse shows its Hebrew or Greek words, those are what is tapped: the verse's
  // own words do not open the word sheet. With the Hebrew/Greek words on, no verse
  // underlines its words.
  const showingWords = !!words && words.length > 0;
  const underlined = underlineWords && !interlinear;
  // A flash (a jump here, or the verse being read aloud) covers the highlight colour, so
  // the text goes back to the colours made for the page.
  // A selected verse stands on the selection's shade, not its highlight colour.
  const onMark = !!markColor && !flashing && !selected;
  return (
    <View
      style={[
        styles.verse,
        verseGap(fontSize),
        interlinear && [styles.verseInterlinear, { borderBottomColor: theme.border }],
        marked && [styles.verseBookmarked, { borderLeftColor: theme.accent }],
        markColor ? { backgroundColor: markColor } : null,
        flashing && { backgroundColor: theme.highlight },
        selected && { backgroundColor: theme.accentSoft },
      ]}
    >
      {tapMode ? (
        // In tap mode the number stands in a column the height of the verse, and the
        // whole column shows or hides the verse's words: an easy target at any text size.
        <View style={styles.tapRow}>
          <Pressable
            onPress={cb.toggle}
            onLongPress={cb.openActions}
            android_ripple={{ color: theme.accentSoft }}
            accessibilityRole="button"
            accessibilityLabel={tapLabel}
            accessibilityState={{ expanded }}
            style={[styles.tapColumn, { width: Math.max(40, Math.round(fontSize * 2)) }]}
          >
            {v.verse > 0 ? (
              <Text allowFontScaling={false} style={[styles.tapNumber, { color: onMark ? theme.markAccent : theme.accent, fontSize: Math.max(14, fontSize - 4), lineHeight }]}>{v.verse}</Text>
            ) : null}
            <Icon name={expanded ? 'expand_less' : 'expand_more'} size={Math.max(12, Math.round(fontSize * 0.6))} color={onMark ? theme.markMuted : theme.muted} />
          </Pressable>
          <View style={styles.tapText}>
            <VerseText
                  appSized
              verse={v}
              fontSize={fontSize}
              onWord={showingWords ? undefined : onWord}
              onLongPress={cb.openActions}
              hasNote={hasNote}
              onNotePress={cb.openUserNote}
              showNumber={false}
              notes={notes}
              onNote={cb.openNote}
              underline={underlined}
              onHighlight={onMark}
              marks={marks}
              selectionTranslation={translation}
            />
          </View>
        </View>
      ) : (
        <VerseText
                  appSized
          verse={v}
          fontSize={fontSize}
          onWord={showingWords ? undefined : onWord}
          onLongPress={cb.openActions}
          hasNote={hasNote}
          onNotePress={cb.openUserNote}
          // The verse number selects the verse, for the bar of its actions.
          onNumberPress={cb.select}
          numberLabel={numberLabel}
          selected={selected}
          shadedBehind
          notes={notes}
          onNote={cb.openNote}
          underline={underlined}
          onHighlight={onMark}
          marks={marks}
          selectionTranslation={translation}
        />
      )}
      {words && words.length > 0 && onWord ? (
        <InterlinearVerse appSized words={words} hebrew={v.book <= 39} fontSize={fontSize} onWord={onWord} showTranslit={showTranslit} hideCantillation={hideCantillation} highlighted={onMark} />
      ) : null}
    </View>
  );
});

/** A button of the selected verses' bar: an icon in a soft pill over a short label. */
function SelectAction({ icon, label, onPress, disabled }: { icon: IconName; label: string; onPress: () => void; disabled?: boolean }) {
  const theme = useTheme();
  const script = scriptOf(label);
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} android_ripple={{ color: theme.accentSoft, borderless: true }} style={[styles.selectAction, disabled && styles.selectActionOff]}>
      <View style={[styles.selectIcon, { backgroundColor: theme.accentSoft }]}>
        <Icon name={icon} size={22} color={theme.accent} />
      </View>
      <Text style={[styles.selectLabel, { color: theme.text }, !!script && { fontFamily: scriptureFont(script, false) }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} maxFontSizeMultiplier={HEADER_MAX_FONT_SCALE}>
        {label}
      </Text>
    </Pressable>
  );
}

/** One of the four round buttons at the top of the verse sheet: an icon over a short label. */
function ActionButton({ icon, label, onPress, accessibilityLabel }: { icon: IconName; label: string; onPress: () => void; accessibilityLabel?: string }) {
  const theme = useTheme();
  const script = scriptOf(label);
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} android_ripple={{ color: theme.accentSoft }} style={styles.actionButton}>
      <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
        <Icon name={icon} color={theme.accent} />
      </View>
      {/* A one-word label (പങ്കുവയ്ക്കുക) shrinks to fit rather than break inside the word;
          a label of several words may take two lines. */}
      <Text
        style={[styles.actionLabel, { color: theme.text }, !!script && { fontFamily: scriptureFont(script, false), fontWeight: 'normal' }]}
        numberOfLines={/\s/.test(label.trim()) ? 2 : 1}
        adjustsFontSizeToFit={!/\s/.test(label.trim())}
        minimumFontScale={0.75}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  crossLoading: { fontSize: 18, paddingVertical: 12, paddingHorizontal: 20 },
  crossRow: { paddingVertical: 12, paddingHorizontal: 20, borderBottomWidth: StyleSheet.hairlineWidth, gap: 4 },
  crossRef: { fontSize: 15, fontWeight: '600' },
  crossMore: { fontSize: 13 },
  crossSource: { fontSize: 12, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 4 },
  screen: { flex: 1 },
  titleButton: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', minHeight: 48, maxWidth: '100%' },
  // Over the Bible's name: the two lines together stay within the bar's 64 points.
  titleButtonStacked: { minHeight: 34 },
  bibleLine: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', marginTop: -2, paddingBottom: 4 },
  bibleLineText: { fontSize: 14, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
  pairBar: { flexDirection: 'row', alignItems: 'center', gap: 10, marginLeft: 12 },
  pairMeasure: { flexDirection: 'row', gap: 0 },
  title: { fontSize: 22, lineHeight: 30, fontWeight: '500' },
  titleName: { flexShrink: 1 },
  titleRoom: { flex: 1, justifyContent: 'center' },
  titleMeasure: { position: 'absolute', left: 0, top: 0, width: 2000, flexDirection: 'row', opacity: 0 },
  body: { flex: 1 },
  loading: { flex: 1 },
  para: { marginBottom: 12 },
  list: { paddingHorizontal: 18, paddingTop: 2, alignSelf: 'center', width: '100%', maxWidth: MAX_CONTENT_WIDTH },
  listWide: { maxWidth: SIDE_BY_SIDE_MAX_WIDTH },
  // Big text keeps a little more of the line for its words.
  listBig: { paddingHorizontal: 14 },
  pair: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 4, marginBottom: 4 },
  pairRow: { flexDirection: 'row', gap: 20 },
  pairSwap: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  pairChooser: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', borderWidth: 1, borderRadius: 14, paddingLeft: 10, paddingRight: 4, paddingVertical: 3 },
  pairChooserText: { flexShrink: 1 },
  pairHead: { fontSize: 14, fontWeight: '700' },
  pairColumn: { flex: 1 },
  pairRight: { paddingVertical: 2, paddingHorizontal: 4, borderRadius: 6 },
  verse: { paddingVertical: 5, borderRadius: 6 },
  verseInterlinear: { paddingBottom: 10, marginBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  tapRow: { flexDirection: 'row', alignItems: 'stretch' },
  tapColumn: { alignItems: 'center', marginLeft: -8, marginRight: 4, borderRadius: 8, overflow: 'hidden' },
  tapNumber: { fontWeight: '700' },
  tapText: { flex: 1 },
  verseBookmarked: { borderLeftWidth: 3, paddingLeft: 8, marginLeft: -11 },
  tip: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 14, marginBottom: 10 },
  tipText: { fontSize: 15, lineHeight: 21 },
  tipButtons: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', columnGap: 4, rowGap: 4, marginTop: 6 },
  // Each a full 48 dp to touch; the card's main action is filled.
  tipButton: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12 },
  tipMain: { borderRadius: 24, paddingHorizontal: 18 },
  tipDismiss: { fontSize: 15, fontWeight: '700' },
  modeHint: { fontSize: 12, marginBottom: 6 },
  sheetGroup: { fontSize: 13, fontWeight: '600', marginTop: 10, marginBottom: 2 },
  heading: { fontWeight: '700', letterSpacing: 1, marginTop: 14, marginBottom: 2 },
  // Letter spacing breaks up Malayalam conjuncts on some phones.
  headingMalayalam: { letterSpacing: 0 },
  nav: { fontSize: 16, fontWeight: '600' },
  arrow: { position: 'absolute', width: 44, height: 44, borderRadius: 22, borderWidth: 1, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 2 },
  swipeLabel: { position: 'absolute', top: '45%', flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20 },
  swipeLabelText: { fontSize: 15, fontWeight: '600' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  fade: { position: 'absolute', left: 0, right: 0, height: 40 },
  sheetSwitch: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 12, marginTop: 6, borderTopWidth: StyleSheet.hairlineWidth },
  sheetSwitchTexts: { flex: 1 },
  sheetSwitchTitle: { fontSize: 16, fontWeight: '500' },
  sheetSwitchDetail: { fontSize: 13, marginTop: 2 },
  playerBar: { paddingHorizontal: 10, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth },
  playerRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  playerRef: { flex: 1, fontSize: 14, marginLeft: 6 },
  playButton: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', marginHorizontal: 2 },
  speedChip: { minWidth: 52, height: 34, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, marginLeft: 4 },
  speedText: { fontSize: 14, fontWeight: '600' },
  backToReading: { alignSelf: 'center', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 18, marginBottom: 6 },
  backToReadingText: { fontSize: 14, fontWeight: '600' },
  markBar: { paddingHorizontal: 18, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, gap: 8 },
  markHint: { fontSize: 13, lineHeight: 18 },
  markRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  markTools: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  markSwatch: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  markSwatchChosen: { borderWidth: 2 },
  markDone: { paddingHorizontal: 20, minHeight: 48, justifyContent: 'center', borderRadius: 999 },
  markDoneText: { fontSize: 15, fontWeight: '600' },
  selectBar: { borderTopWidth: StyleSheet.hairlineWidth, borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingTop: 10, shadowColor: '#3C280F', shadowOpacity: 0.1, shadowRadius: 12, shadowOffset: { width: 0, height: -4 }, elevation: 8 },
  selectHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6, paddingBottom: 8, minHeight: 32 },
  selectBack: { marginRight: 2 },
  selectTitle: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  selectCount: { fontSize: 13, flexShrink: 0 },
  flex: { flex: 1 },
  selectActions: { flexDirection: 'row', justifyContent: 'space-between' },
  selectAction: { flex: 1, alignItems: 'center', gap: 5, paddingVertical: 2 },
  selectActionOff: { opacity: 0.35 },
  selectIcon: { width: 46, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  selectLabel: { fontSize: 11.5 },
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    maxWidth: '88%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 24,
  },
  toastText: { flexShrink: 1, fontSize: 14, fontWeight: '600', textAlign: 'center' },
  toastAction: { minHeight: 40, justifyContent: 'center', paddingLeft: 12, paddingRight: 4 },
  toastActionText: { textDecorationLine: 'underline' },
  noteText: { fontSize: 16, lineHeight: 23, paddingBottom: 8 },
  swatchLabel: { fontSize: 13, fontWeight: '500', marginBottom: 10 },
  swatchRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 14 },
  swatch: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  actionButtons: { flexDirection: 'row', justifyContent: 'space-between', columnGap: 4, marginBottom: 16 },
  // Four share the row; a long Malayalam or Tamil label takes two lines instead of being cut.
  actionButton: { flex: 1, maxWidth: 96, alignItems: 'center', gap: 6, paddingVertical: 4, borderRadius: 12, overflow: 'hidden' },
  actionIcon: { width: 56, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  actionLabel: { fontSize: 12, fontWeight: '500', textAlign: 'center' },
  notePreview: { flexDirection: 'row', gap: 10, padding: 12, borderRadius: 12, marginBottom: 16 },
  notePreviewText: { flex: 1, fontSize: 14, lineHeight: 20 },
  actionsDivider: { height: StyleSheet.hairlineWidth, marginBottom: 4 },
  noteInput: { minHeight: 120, maxHeight: 220, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: 12, fontSize: 16, lineHeight: 22, textAlignVertical: 'top' },
  noteVerse: { fontSize: 15, lineHeight: 22, marginBottom: 10 },
  noteButtons: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 },
  noteDelete: { fontSize: 15 },
  noteSave: { paddingHorizontal: 22, paddingVertical: 10, borderRadius: 10 },
  noteSaveText: { fontSize: 16, fontWeight: '600' },
  actionsPreview: { fontSize: 15, lineHeight: 22, marginBottom: 12 },
  failed: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  failedText: { fontSize: 16, textAlign: 'center' },
  failedButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 },
  wordRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth, gap: 12 },
  wordRowText: { fontSize: 17, flexShrink: 1 },
  wordRowId: { fontSize: 14, fontVariant: ['tabular-nums'] },
});
