import type { EditionId } from './edition';
import { translationInfo } from './types';

/**
 * The copyright and licence notices shown on the Sources and licences screen, in
 * English. Each entry gives the work and its holder, the licence, the source and any
 * modifications, which the CC BY and CC BY-SA licences require to be stated. The
 * third-party software list is generated (src/notices.json, scripts/notices.mjs).
 * Kept in step with README.md ("Sources and licences").
 */
export interface Link {
  label: string;
  url: string;
}

export interface Source {
  title: string;
  /** The work, its author or copyright holder, and its status. */
  notice: string;
  licence?: Link;
  source?: Link[];
  modifications?: string;
}

export interface Section {
  heading: string;
  sources: Source[];
}

const CC_BY_SA = { label: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' };
const CC_BY = { label: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' };
const CC0 = { label: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' };
const OFL = { label: 'SIL Open Font License 1.1 (text below)', url: 'https://openfontlicense.org' };
const APACHE = { label: 'Apache License 2.0 (text below)', url: 'https://www.apache.org/licenses/LICENSE-2.0' };
const MIT = { label: 'MIT License (text below)', url: 'https://opensource.org/license/mit' };

const KJV: Source = {
  title: 'King James Version (1769)',
  notice: 'Public domain, except in the United Kingdom, where rights in the Authorized Version are vested in the Crown.',
  source: [{ label: "eBible.org (eng-kjv2006, with Strong's numbers)", url: 'https://ebible.org/find/details.php?id=eng-kjv2006' }],
};

const BSB: Source = {
  title: 'Berean Standard Bible',
  notice: 'BSB Publishing. Dedicated to the public domain.',
  licence: CC0,
  source: [
    { label: 'berean.bible', url: 'https://berean.bible' },
    { label: 'CrossWire SWORD module BSB 2.0', url: 'https://www.crosswire.org/sword/modules/ModInfo.jsp?modName=BSB' },
  ],
  modifications: 'Section headings and parallel-passage references omitted.',
};

const WEB: Source = {
  title: 'World English Bible',
  notice: 'Public domain. “World English Bible” is a trademark of eBible.org, used for this text, whose verses are unchanged.',
  source: [{ label: 'eBible.org (engwebp)', url: 'https://ebible.org/find/details.php?id=engwebp' }],
  modifications: "Verse text unchanged. The translators' notes before a few books, the speaker labels in the Song of Songs and the five book headings of the Psalms omitted; the Strong's numbers of the source not used.",
};

const LSV: Source = {
  title: 'Literal Standard Version',
  notice: 'The Holy Bible in English, Literal Standard Version, copyright \u00a9 2020 Covenant Press and the Covenant Christian Coalition.',
  licence: CC_BY_SA,
  source: [
    { label: 'eBible.org (englsv)', url: 'https://ebible.org/find/details.php?id=englsv' },
    { label: 'lsvbible.com', url: 'https://www.lsvbible.com' },
  ],
  modifications:
    "Words unchanged. The Psalms\u2019 titles, printed at the start of verse 1, shown as titles; the \u201c||\u201d between poetic lines shown as line breaks; alternative renderings in double brackets (\u201c[[or a sin-offering]]\u201d) shown as footnotes; the empty verses 3 John 1:15 and Revelation 12:18 left out; the Strong's numbers of the source not used: its words are linked to the Hebrew and Greek by carrying over the links of the KJV and the BSB, and by machine alignment for some of the rest. The modified text is distributed under CC BY-SA 4.0.",
};

const ASV: Source = {
  title: 'American Standard Version (1901)',
  notice: 'Public domain.',
  source: [{ label: 'eBible.org (eng-asv)', url: 'https://ebible.org/find/details.php?id=eng-asv' }],
  modifications: "Verse text unchanged. The preface omitted; the note \u201cFor the Chief Musician, on my stringed instruments\u201d after Habakkuk 3:19 shown at the end of that verse; the Strong's numbers of the source not used: its words are linked to the Hebrew and Greek by carrying over the links of the KJV and the BSB, and by machine alignment for some of the rest.",
};

const MALAYALAM: Source = {
  title: 'Sathyavedapusthakam 1910 (Malayalam)',
  notice: '© 2015 The Free Bible Foundation. Revised edition in contemporary orthography.',
  licence: CC_BY_SA,
  source: [
    { label: 'eBible.org (mal2015)', url: 'https://ebible.org/find/details.php?id=mal2015' },
    { label: 'Malayalam Wikisource', url: 'https://ml.wikisource.org/wiki/സത്യവേദപുസ്തകം' },
  ],
  modifications:
    'Titus 2–3, duplicated from Titus 1 in the source, restored from the 1910 text (Malayalam Wikisource, public domain); 19 spelling errors corrected; extraneous text at Titus 1:1, five illustration captions and two section headings removed; the five book headings of the Psalms omitted. When the reader chooses, the text is shown in Manglish (the Malayalam in English letters), transliterated by the app. The modified text is distributed under CC BY-SA 4.0.',
};

const MALAYALAM_IRV: Source = {
  title: 'Indian Revised Version (Malayalam)',
  notice: '\u00a9 2017, 2019 Bridge Connectivity Solutions.',
  licence: CC_BY_SA,
  source: [{ label: 'eBible.org (mal)', url: 'https://ebible.org/find/details.php?id=mal' }],
  modifications:
    "The translators' introduction and outline before each book, and section headings, omitted; book names taken from each book's running head; two verses printed as one (\u201c\\v 30-31\u201d) kept under the first, the second marked as joined to it. When the reader chooses, the text is shown in Manglish (the Malayalam in English letters), transliterated by the app. The modified text is distributed under CC BY-SA 4.0.",
};

// Biblica's terms for a changed copy: the Biblica\u00ae trademark removed from it, the changes
// named, the original credited in the words given, and the copyright notice shown.
const MALAYALAM_OMCV: Source = {
  title: 'Open Malayalam Contemporary Version',
  notice:
    'Biblica\u00ae Open Malayalam Contemporary Version\u2122, Copyright \u00a9 1997, 2005, 2017, 2020 by Biblica, Inc. \u201cBiblica\u201d is a trademark registered in the United States Patent and Trademark Office by Biblica, Inc. The original work by Biblica, Inc. is available for free at www.biblica.com and open.bible.',
  licence: CC_BY_SA,
  source: [
    { label: 'eBible.org (malc)', url: 'https://ebible.org/find/details.php?id=malc' },
    { label: 'open.bible', url: 'https://open.bible' },
  ],
  modifications:
    'Section headings omitted; verses printed together (\u201c\\v 17-18\u201d) kept under the first, the others marked as joined to it; links from the words to the Hebrew and Greek added. As a changed copy it is shown without the Biblica\u00ae trademark. When the reader chooses, the text is shown in Manglish (the Malayalam in English letters), transliterated by the app. The modified text is distributed under CC BY-SA 4.0.',
};

const MALAYALAM_LINKS: Source = {
  title: 'Malayalam word alignment',
  notice:
    'Links from the Malayalam text to the Hebrew and Greek words, generated by a language model with the STEPBible data and corrected by rule. Machine-generated; not fully reviewed. Derived from the works above and below; distributed under CC BY-SA 4.0.',
  licence: CC_BY_SA,
};

const TAMIL: Source = {
  title: 'Indian Revised Version (Tamil)',
  notice: '© 2017, 2019 Bridge Connectivity Solutions.',
  licence: CC_BY_SA,
  source: [{ label: 'eBible.org (tam2017)', url: 'https://ebible.org/find/details.php?id=tam2017' }],
  modifications: "The translators' introduction and outline before each book, and section headings, omitted; eight stray zero-width non-joiners and four stray numbers at the start of verses (Joshua 15:11, Song of Songs 7:9, Acts 1:1, and the \u201c-18\u201d of Revelation 12:17\u201318) removed; book names taken from each book's running head. The modified text is distributed under CC BY-SA 4.0.",
};

const HINDI: Source = {
  title: 'Indian Revised Version (Hindi)',
  notice: '\u00a9 2017, 2018, 2019 Bridge Connectivity Solutions.',
  licence: CC_BY_SA,
  source: [{ label: 'eBible.org (hin2017)', url: 'https://ebible.org/find/details.php?id=hin2017' }],
  modifications:
    "The translators' introduction and outline before each book, section headings and the five book headings of the Psalms omitted; footnote markers set straight after the word they explain rather than after the space following it; seven stray zero-width joiners removed and seven nuktas typed after a vowel sign put before it; the Old Testament references the editors print in bold italics after quoted verses, \u201c(\u092d\u091c. 2:7)\u201d, moved into cross-reference notes; book names taken from each book's short title. The modified text is distributed under CC BY-SA 4.0.",
};

const TAMIL_LINKS: Source = {
  title: 'Tamil word alignment',
  notice:
    'Links from the Tamil text to the Hebrew and Greek words, generated by a language model with the STEPBible data. Machine-generated; not reviewed. Derived from the works above and below; distributed under CC BY-SA 4.0.',
  licence: CC_BY_SA,
};

const INTRODUCTIONS = (edition: EditionId): Source => ({
  title: 'Book introductions',
  notice:
    '\u00a9 2026 Rivers Research. Written for these apps: who wrote each book, when and for whom, its themes, outline and key verses.' +
    (edition === 'en'
      ? ''
      : ' The English text is the original; the ' +
        (edition === 'ml' ? 'Malayalam' : edition === 'ta' ? 'Tamil' : 'Malayalam, Tamil and Hindi') +
        ' translation was made with a language model and is being reviewed by native speakers.'),
  licence: CC_BY_SA,
});

const STEPBIBLE: Source = {
  title: 'Translators Amalgamated Hebrew OT and Greek NT (TAHOT, TAGNT)',
  notice:
    'STEPBible.org, Tyndale House, Cambridge. Hebrew text: Westminster Leningrad Codex 4.20, via Open Scriptures. English glosses of the Greek based on the Berean Study Bible, used with permission.',
  licence: CC_BY,
  source: [
    { label: 'STEPBible.org', url: 'https://www.stepbible.org' },
    { label: 'github.com/STEPBible/STEPBible-Data', url: 'https://github.com/STEPBible/STEPBible-Data' },
  ],
  modifications:
    'Greek words found only in the Nestle-Aland editions omitted; readings of the Textus Receptus and the Byzantine text shown where they differ, with the Nestle-Aland reading noted; Hebrew paragraph marks pe (פ) and samekh (ס) removed; verses mapped to the KJV versification.',
};

const STRONGS: Source = {
  title: "Strong's Hebrew and Greek Dictionaries (1890)",
  notice:
    'James Strong (1890, 1894). Public domain. Digital edition \u00a9 2009\u20132010 Open Scriptures, CC BY-SA (from XML by Ulrik Petersen (Greek) and David Instone-Brewer, edited by David Troidl (Hebrew)). The adapted table is distributed under CC BY-SA 4.0.',
  licence: CC_BY_SA,
  source: [{ label: 'github.com/openscriptures/strongs', url: 'https://github.com/openscriptures/strongs' }],
  modifications: 'Short glosses (from the STEPBible data) and unaccented search forms added.',
};

const ABBOTT_SMITH: Source = {
  title: 'A Manual Greek Lexicon of the New Testament (1922)',
  notice: 'G. Abbott-Smith. Public domain. TEI edition by the translatable-exegetical-tools project, public domain.',
  source: [{ label: 'github.com/translatable-exegetical-tools/Abbott-Smith', url: 'https://github.com/translatable-exegetical-tools/Abbott-Smith' }],
  modifications: 'Verse references made into links.',
};

const BDB: Source = {
  title: 'A Hebrew and English Lexicon of the Old Testament (1906)',
  notice:
    'F. Brown, S. R. Driver and C. A. Briggs. Public domain. Digital edition by the Open Scriptures Hebrew Bible Project, via the CrossWire BDB Glosses module.',
  licence: CC_BY,
  source: [{ label: 'github.com/openscriptures/HebrewLexicon', url: 'https://github.com/openscriptures/HebrewLexicon' }],
  modifications: 'Verse references made into links; the headword omitted where the word sheet shows it.',
};

const CROSS_REFERENCES: Source = {
  title: 'Cross references',
  notice:
    'OpenBible.info, drawing on the Treasury of Scripture Knowledge (public domain), with each link ranked by readers\u2019 votes.',
  licence: CC_BY,
  source: [{ label: 'openbible.info/labs/cross-references', url: 'https://www.openbible.info/labs/cross-references/' }],
  modifications: 'Up to ten links per verse kept, the most voted first, links with no votes left out; a range running on into the next book kept as its first verse; links to verses the KJV does not number left out.',
};

// The voice the Malayalam app carries: Indic Tiny TTS, whose CC BY licence asks for credit
// to the model and to the Rasa recordings it learnt from; its vocoder is Vocos, MIT.
const VOICE: Source = {
  title: 'Malayalam voice (Indic Tiny TTS)',
  notice:
    'Indic Tiny TTS: Malayalam, by Sulabh Katiyar (2026), trained on the Malayalam recordings of Rasa, AI4Bharat (Rasa: Building Expressive Speech Synthesis Systems for Indian Languages in Low-resource Settings, Interspeech 2024). The voice reads Malayalam script itself; no speech-sound converter is used.',
  licence: CC_BY,
  source: [
    { label: 'huggingface.co/sulabhkatiyar/indic-tiny-tts-malayalam', url: 'https://huggingface.co/sulabhkatiyar/indic-tiny-tts-malayalam' },
    { label: 'Rasa, AI4Bharat', url: 'https://huggingface.co/datasets/ai4bharat/Rasa' },
  ],
  modifications:
    'Its three parts and the steps between them joined into one model for the phone, with its numbers stored at 16-bit precision; read phrase by phrase, with rests between phrases and verses, each verse brought to one level.',
};

const VOCODER: Source = {
  title: 'Vocos (the voice\u2019s vocoder)',
  notice: 'Copyright (c) 2023 Charactr Inc. The pretrained weights charactr/vocos-mel-24khz, unchanged.',
  licence: MIT,
  source: [
    { label: 'github.com/gemelo-ai/vocos', url: 'https://github.com/gemelo-ai/vocos' },
    { label: 'huggingface.co/charactr/vocos-mel-24khz', url: 'https://huggingface.co/charactr/vocos-mel-24khz' },
  ],
};

const PARALLELS: Source = {
  title: 'Parallel passages',
  notice: 'UBS Parallel Passages Database, \u00a9 2023 United Bible Societies.',
  licence: CC_BY_SA,
  source: [{ label: 'github.com/ubsicap/ubs-open-license', url: 'https://github.com/ubsicap/ubs-open-license/tree/main/parallel%20passages' }],
  modifications:
    'Word-level match markings dropped; only parallels within one Testament kept (Old Testament quotations in the New left out); Hebrew and Greek verse numbers converted to KJV numbering with the STEPBible data; pieces of one book a verse apart joined into one passage. The modified data is distributed under CC BY-SA 4.0.',
};

const FONTS = (edition: EditionId): Source => ({
  title: 'Fonts',
  notice:
    (edition === 'ml'
      ? 'Noto Serif Hebrew, Noto Sans Malayalam, Noto Serif Malayalam'
      : edition === 'ta'
        ? 'Noto Serif Hebrew, Noto Sans Tamil, Noto Serif Tamil'
        : edition === 'all'
          ? 'Noto Serif Hebrew, Noto Sans and Noto Serif Malayalam, Tamil and Devanagari'
          : 'Noto Serif Hebrew') + '. © 2022 The Noto Project Authors.',
  licence: OFL,
});

const ICONS: Source = {
  title: 'Icons',
  notice: 'Material Symbols Rounded. © Google LLC.',
  licence: APACHE,
  source: [{ label: 'fonts.google.com/icons', url: 'https://fonts.google.com/icons' }],
  modifications: 'Reduced to the icons used, at one weight and size.',
};

const PAINTINGS: Source = {
  title: 'Verse card pictures',
  notice:
    'Watercolour paintings made for this app with FLUX.2 [klein] 4B by Black Forest Labs (Apache License 2.0), run with stable-diffusion.cpp. The prompts and settings are in the app\u2019s source, in assets/cards/SOURCES.md.',
  source: [{ label: 'github.com/donfluids/Bible', url: 'https://github.com/donfluids/Bible/blob/HEAD/assets/cards/SOURCES.md' }],
};

const APP_NAME: Record<EditionId, string> = { en: 'Bible', ml: 'വേദപുസ്തകം', ta: 'வேதாகமம்', all: 'Bibles' };

const APP = (edition: EditionId): Source => ({
  title: APP_NAME[edition],
  notice:
    '\u00a9 2026 Rivers Research. The licence covers the source code of the app; the texts, data, fonts and pictures keep the licences given above. The databases inside the app are offered as a whole under CC BY-SA 4.0; each text and data set in them keeps its own licence given above, and the public-domain and CC BY parts may be reused on those terms. The scripts that build the databases are at github.com/donfluids/Bible, with the databases of the one-language apps; the four-language app\u2019s database, too large for that site, is built by the same scripts from the same sources. Nothing in a store\u2019s terms restricts what these licences allow.',
  licence: MIT,
  source: [{ label: 'github.com/donfluids/Bible', url: 'https://github.com/donfluids/Bible' }],
});

export function sectionsFor(edition: EditionId): Section[] {
  const texts =
    edition === 'ml'
      ? [MALAYALAM, MALAYALAM_IRV, MALAYALAM_OMCV, MALAYALAM_LINKS, KJV, BSB, LSV, ASV]
      : edition === 'ta'
        ? // The word links join the list once the Tamil is aligned.
          [TAMIL, ...(translationInfo('TAM').tagged ? [TAMIL_LINKS] : []), KJV, BSB, LSV, ASV]
        : edition === 'all'
          ? [KJV, BSB, WEB, LSV, ASV, MALAYALAM, MALAYALAM_LINKS, TAMIL, ...(translationInfo('TAM').tagged ? [TAMIL_LINKS] : []), HINDI]
          : [KJV, BSB, WEB, LSV, ASV];
  return [
    { heading: 'Scripture texts', sources: texts },
    { heading: 'Hebrew and Greek data', sources: [STEPBIBLE, STRONGS] },
    { heading: 'Dictionaries, cross references, parallels and introductions', sources: [ABBOTT_SMITH, BDB, CROSS_REFERENCES, PARALLELS, INTRODUCTIONS(edition)] },
    ...(edition === 'ml' || edition === 'all' ? [{ heading: 'Voice', sources: [VOICE, VOCODER] }] : []),
    { heading: 'Fonts, icons and pictures', sources: [FONTS(edition), ICONS, PAINTINGS] },
    { heading: 'Software', sources: [APP(edition)] },
  ];
}
