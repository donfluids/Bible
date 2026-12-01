import { ENGLISH_SHORT_NAMES, HINDI_SHORT_NAMES, MALAYALAM_SHORT_NAMES, TAMIL_SHORT_NAMES } from './refs';
import { manglish } from './manglish';
import type { TranslationId } from './types';

/** The short name of a book for the reader's top bar (see MALAYALAM_SHORT_NAMES in refs.ts). */
export function shortBookName(book: number, translation: TranslationId): string {
  if (translation === 'MALM') return manglish(MALAYALAM_SHORT_NAMES[book - 1] ?? '');
  const list = translation === 'MAL' ? MALAYALAM_SHORT_NAMES : translation === 'TAM' ? TAMIL_SHORT_NAMES : translation === 'HIN' ? HINDI_SHORT_NAMES : ENGLISH_SHORT_NAMES;
  return list[book - 1] ?? '';
}
