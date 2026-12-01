// How a Bible's text is shown: a Malayalam Bible in Manglish (the Manglish Bible always, the
// others when Settings asks for it, src/manglish.ts), every other one as it is.
import { manglish } from './manglish';
import { translationInfo } from './types';
import type { TranslationId } from './types';

/** Whether a Bible's text is drawn in Manglish: the Manglish Bible, or a Malayalam one with the setting on. */
export function showsManglish(translation: TranslationId, setting: boolean): boolean {
  const info = translationInfo(translation);
  return !!info.manglish || (setting && info.script === 'ml');
}

/** The script a Bible's text is drawn in; none for English letters. */
export function shownScript(translation: TranslationId, setting: boolean) {
  return showsManglish(translation, setting) ? undefined : translationInfo(translation).script;
}

/** The line height multiplier for a Bible's text as it is drawn. */
export function shownLineHeight(translation: TranslationId, setting: boolean): number {
  return showsManglish(translation, setting) ? translationInfo('KJV').lineHeight : translationInfo(translation).lineHeight;
}

/** Text of a Bible as it is shown: Malayalam in Manglish when `on`, anything else as it is. */
export function shownText(text: string, on: boolean, sentenceStart = true): string {
  return on && /[ഀ-ൿ]/.test(text) ? manglish(text, sentenceStart) : text;
}
