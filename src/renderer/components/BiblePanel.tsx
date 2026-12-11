import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '../stores/appStore';
import type { BibleBook, BibleReference, BibleSearchResult, BibleVerse, BibleVersion, Scene, WordStudyEntry } from '../types';
import { WordStudyCard } from './WordStudyCard';
import { annotateTextWithStrongsSync } from '../services/lexicon-annotator';
import { type, fontWeight, numeric } from '../styles/type';
import { CustomDropdown } from './CustomDropdown';
import { isFocusedDock } from './dock/dockFocus';
import { useBarPosition, MoveBarButton } from '../hooks/useBarPosition';
import { Block, BlockButton } from './Block';
import { useI18n } from '../../i18n/useI18n';
import { BackgroundPicker, BackgroundPopover, getBackgroundFromTheme } from './BackgroundPicker';
import { resolveEffectiveTheme } from './display/ProgramSurface';
import { FxAnimationPopover } from './FxAnimationPopover';
import { BibleGridPicker } from './BibleGridPicker';
/* Default import, then read the names off it: the dev server serves this
   CommonJS file with a default export only, so a named import boots a blank
   page. */
import dualVerse from '../../shared/dual-verse.cjs';
const { secondaryVerseNumber, secondaryDrift, secondaryDriftNotice, SECONDARY_MISSING_NOTICE } = dualVerse;

/** The service owns the reference grammar, so the panel asks it what the box
    holds rather than carrying a second one; a missing bridge or a failed call
    is simply "not a reference". */
async function parseViaService(query: string, versionId: string) {
  try {
    return (await window.BSP?.bible?.parseReference?.({ query, versionId })) ?? null;
  } catch (_) {
    return null;
  }
}

/** Where a reference starts and stops, whichever order it names its verses, and
    whether it is a passage — a verse or chapter range — rather than one place.
    An unnamed verse end comes back as 999, so only a named range spans. */
function referenceBounds(ref: BibleReference) {
  const start = Math.min(ref.verseStart, ref.verseEnd);
  const end = Math.max(ref.verseStart, ref.verseEnd);
  return { start, end, spans: ref.chapterEnd > ref.chapter || (ref.verseGiven && end > start) };
}

const FALLBACK_BOOKS = ['Genesis', 'Exodus', 'Psalms', 'Isaiah', 'Matthew', 'Mark', 'Luke', 'John', 'Acts', 'Romans', 'Revelation'];

/** Shown until the Bible service reports what it actually has. Module-level so
    the list keeps one identity across renders. */
const FALLBACK_VERSIONS: BibleVersion[] = [
  { id: 'KJV', name: 'King James Version', abbreviation: 'KJV', language: 'en', books: [] },
  { id: 'ASV', name: 'American Standard Version', abbreviation: 'ASV', language: 'en', books: [] },
  { id: 'Darby', name: 'Darby Translation', abbreviation: 'DBY', language: 'en', books: [] },
  { id: 'YLT', name: "Young's Literal Translation", abbreviation: 'YLT', language: 'en', books: [] },
  { id: 'LSG', name: 'Louis Segond 1910', abbreviation: 'LSG', language: 'fr', books: [] },
  { id: 'OST', name: 'Ostervald', abbreviation: 'OST', language: 'fr', books: [] },
  { id: 'RV1909', name: 'Reina-Valera 1909', abbreviation: 'RVR', language: 'es', books: [] },
];

/** The fast-version bar has five slots — the number it has always had. The
    operator fills them; an unset key means "not chosen yet", which shows the
    first five installed so a fresh profile looks exactly as it did before. */
const PIN_STORAGE_KEY = 'bsp_biblePinnedVersions';
const PIN_SLOTS = 5;

function readPinnedVersions(): string[] | null {
  try {
    const raw = localStorage.getItem(PIN_STORAGE_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, PIN_SLOTS);
  } catch (_) {
    return null;
  }
}

function storePinnedVersions(ids: string[]) {
  try {
    localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(ids.slice(0, PIN_SLOTS)));
  } catch (_) { /* a full quota is not a reason to stop switching translations */ }
}

/**
 * Where the dock was left: translation, book and chapter.
 *
 * The panel is created from scratch in a window of its own when it is popped
 * out — and again when it is closed and reopened — so without this it opened
 * on Genesis 1 KJV and the operator lost the passage they were reading. It is
 * the same file both windows read, so both open on the same place.
 */
const POSITION_STORAGE_KEY = 'bsp_biblePosition';

type BiblePosition = { version: string; book: string; chapter: number };

function readBiblePosition(): Partial<BiblePosition> {
  try {
    const raw = localStorage.getItem(POSITION_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const version = typeof parsed.version === 'string' && parsed.version ? parsed.version : undefined;
    const book = typeof parsed.book === 'string' && parsed.book ? parsed.book : undefined;
    const chapter = Number(parsed.chapter);
    return {
      ...(version ? { version } : {}),
      ...(book ? { book } : {}),
      ...(Number.isFinite(chapter) && chapter >= 1 ? { chapter: Math.floor(chapter) } : {}),
    };
  } catch (_) {
    return {};
  }
}

function storeBiblePosition(position: BiblePosition) {
  try {
    localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify(position));
  } catch (_) { /* a full quota is not a reason to move the dock */ }
}

function normalizeSearchText(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function toSuperscript(num: number): string {
  const map: Record<string, string> = {
    '0': '⁰',
    '1': '¹',
    '2': '²',
    '3': '³',
    '4': '⁴',
    '5': '⁵',
    '6': '⁶',
    '7': '⁷',
    '8': '⁸',
    '9': '⁹',
  };
  return String(num)
    .split('')
    .map((d) => map[d] || d)
    .join('');
}

/**
 * Marks what the search actually caught. Each word of the query is highlighted
 * on its own rather than only the whole phrase, so a multi-word search still
 * shows why a verse ranked where it did.
 */
function highlightTerm(text: string, term: string): React.ReactNode {
  const words = term.split(/\s+/).filter((w) => w.length >= 2);
  if (!words.length) return text;
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  if (parts.length === 1) return text;
  const lower = new Set(words.map((w) => w.toLowerCase()));
  return parts.map((part, i) =>
    lower.has(part.toLowerCase())
      ? <mark key={i} style={styles.mark}>{part}</mark>
      : <span key={i}>{part}</span>
  );
}

function bookCandidateMatches(input: string, books: BibleBook[]) {
  const candidate = normalizeSearchText(input).toLowerCase();
  const compact = candidate.replace(/\s+/g, '');
  if (candidate.length < 3 && !/^[1-3]\s*\p{L}{2,}/u.test(candidate)) return false;
  return books.some((book) => {
    const name = normalizeSearchText(book.name).toLowerCase();
    const compactName = name.replace(/\s+/g, '');
    return name === candidate ||
      name.startsWith(candidate) ||
      compactName === compact ||
      compactName.startsWith(compact);
  });
}

const BOOK_ALIASES: Record<string, string> = {
  gen: 'Genesis', ge: 'Genesis',
  ex: 'Exodus', exo: 'Exodus',
  lev: 'Leviticus', le: 'Leviticus',
  num: 'Numbers', nu: 'Numbers',
  deut: 'Deuteronomy', dt: 'Deuteronomy',
  josh: 'Joshua', jos: 'Joshua',
  judg: 'Judges', jdg: 'Judges',
  ruth: 'Ruth', ru: 'Ruth',
  '1sam': '1 Samuel', '1 sam': '1 Samuel', '1sa': '1 Samuel',
  '2sam': '2 Samuel', '2 sam': '2 Samuel', '2sa': '2 Samuel',
  '1kings': '1 Kings', '1 kings': '1 Kings', '1ki': '1 Kings',
  '2kings': '2 Kings', '2 kings': '2 Kings', '2ki': '2 Kings',
  '1chron': '1 Chronicles', '1 chron': '1 Chronicles',
  '2chron': '2 Chronicles', '2 chron': '2 Chronicles',
  ezra: 'Ezra', ezr: 'Ezra',
  neh: 'Nehemiah', ne: 'Nehemiah',
  esth: 'Esther', est: 'Esther',
  job: 'Job',
  ps: 'Psalms', psa: 'Psalms', psalm: 'Psalms', psalms: 'Psalms',
  prov: 'Proverbs', pr: 'Proverbs', pro: 'Proverbs',
  ecc: 'Ecclesiastes', eccl: 'Ecclesiastes',
  song: 'Song of Solomon', sos: 'Song of Solomon', canticles: 'Song of Solomon',
  isa: 'Isaiah', is: 'Isaiah',
  jer: 'Jeremiah', je: 'Jeremiah',
  lam: 'Lamentations', la: 'Lamentations',
  ezek: 'Ezekiel', eze: 'Ezekiel',
  dan: 'Daniel', da: 'Daniel',
  hos: 'Hosea', ho: 'Hosea',
  joel: 'Joel', joe: 'Joel',
  amos: 'Amos', am: 'Amos',
  obad: 'Obadiah', ob: 'Obadiah',
  jonah: 'Jonah', jon: 'Jonah',
  mic: 'Micah', mi: 'Micah',
  nah: 'Nahum', na: 'Nahum',
  hab: 'Habakkuk', habk: 'Habakkuk',
  zeph: 'Zephaniah', zep: 'Zephaniah',
  hag: 'Haggai', hgg: 'Haggai',
  zech: 'Zechariah', zec: 'Zechariah',
  mal: 'Malachi', ml: 'Malachi',
  matt: 'Matthew', mt: 'Matthew', mat: 'Matthew',
  mark: 'Mark', mk: 'Mark', mrk: 'Mark',
  luke: 'Luke', lk: 'Luke', luk: 'Luke',
  john: 'John', jn: 'John', jhn: 'John', joh: 'John',
  acts: 'Acts', ac: 'Acts',
  rom: 'Romans', ro: 'Romans', roms: 'Romans',
  '1cor': '1 Corinthians', '1 cor': '1 Corinthians',
  '2cor': '2 Corinthians', '2 cor': '2 Corinthians',
  gal: 'Galatians', ga: 'Galatians',
  eph: 'Ephesians', ep: 'Ephesians',
  phil: 'Philippians', php: 'Philippians',
  col: 'Colossians', cls: 'Colossians',
  '1thess': '1 Thessalonians', '1 th': '1 Thessalonians',
  '2thess': '2 Thessalonians', '2 th': '2 Thessalonians',
  '1tim': '1 Timothy', '1 ti': '1 Timothy',
  '2tim': '2 Timothy', '2 ti': '2 Timothy',
  titus: 'Titus', tit: 'Titus',
  philem: 'Philemon', phm: 'Philemon',
  heb: 'Hebrews', he: 'Hebrews',
  jas: 'James', jm: 'James', james: 'James',
  '1pet': '1 Peter', '1 pe': '1 Peter', '1pt': '1 Peter',
  '2pet': '2 Peter', '2 pe': '2 Peter', '2pt': '2 Peter',
  '1john': '1 John', '1 john': '1 John', '1jn': '1 John', '1 jn': '1 John', '1joh': '1 John', '1 joh': '1 John',
  '2john': '2 John', '2 john': '2 John', '2jn': '2 John', '2 jn': '2 John', '2joh': '2 John', '2 joh': '2 John',
  '3john': '3 John', '3 john': '3 John', '3jn': '3 John', '3 jn': '3 John', '3joh': '3 John', '3 joh': '3 John',
  jude: 'Jude', jud: 'Jude',
  rev: 'Revelation', re: 'Revelation', revelations: 'Revelation',
};

/* The 66 books in canon order. Scripture files list books in this order, so
   when a translation prints the names in another language ("Ecclésiaste",
   "Eclesiastés") a typed English abbreviation still finds the right book by
   position — name lookup alone resolves to nothing there. */
const CANONICAL_BOOK_ORDER = [
  'Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth',
  '1 Samuel', '2 Samuel', '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles', 'Ezra',
  'Nehemiah', 'Esther', 'Job', 'Psalms', 'Proverbs', 'Ecclesiastes', 'Song of Solomon',
  'Isaiah', 'Jeremiah', 'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos',
  'Obadiah', 'Jonah', 'Micah', 'Nahum', 'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah',
  'Malachi', 'Matthew', 'Mark', 'Luke', 'John', 'Acts', 'Romans', '1 Corinthians',
  '2 Corinthians', 'Galatians', 'Ephesians', 'Philippians', 'Colossians', '1 Thessalonians',
  '2 Thessalonians', '1 Timothy', '2 Timothy', 'Titus', 'Philemon', 'Hebrews', 'James',
  '1 Peter', '2 Peter', '1 John', '2 John', '3 John', 'Jude', 'Revelation',
];

/** One key shape for "ecc" and "Eccl." and "1 The" — folding and stripping
    punctuation so a typed abbreviation compares to a book name directly. */
function foldBookKey(value: string) {
  return normalizeSearchText(value).toLowerCase().replace(/[^a-z0-9]/g, '');
}

const FOLDED_BOOK_ALIASES = new Map<string, string>();
for (const [alias, book] of Object.entries(BOOK_ALIASES)) {
  const key = foldBookKey(alias);
  if (key && !FOLDED_BOOK_ALIASES.has(key)) FOLDED_BOOK_ALIASES.set(key, book);
}

/** What the operator sees for a translation: its abbreviation, not the id.
    An imported plugin shares its text with the bundled translation and only the
    id differs, so "KJV_EWB" on the projector would be an internal name read out
    to the congregation. */
function versionLabelFor(id: string | undefined, versions: BibleVersion[]) {
  if (!id) return '';
  return versions.find((v) => v.id === id)?.abbreviation || id;
}

function resolveBookName(canonical: string, books: BibleBook[]) {
  const exact = books.find((b) => foldBookKey(b.name) === foldBookKey(canonical));
  if (exact) return exact.name;
  if (books.length < 66) return null;
  const index = CANONICAL_BOOK_ORDER.indexOf(canonical);
  return index >= 0 ? books[index]?.name || null : null;
}

/**
 * Completes the book name the operator is part-way through typing, the way
 * EasyWorship finishes "1 The" as "1 Thessalonians": an exact abbreviation or
 * an unambiguous beginning. "Ecc" → "Ecclesiastes"; "e" stays as typed,
 * because Exodus, Ezra, Esther, Job… are all still in play.
 */
function completeBookName(input: string, books: BibleBook[]): string | null {
  const typed = foldBookKey(input);
  /* An optional leading book number, then letters only — a chapter number
     makes this a reference, not a book name. Three letters before anything
     happens: "am", "he", "is" are words as often as they are books, and this
     box also searches the text. */
  if (!/^[1-3]?[a-z]{3,}$/.test(typed)) return null;

  const exactAlias = FOLDED_BOOK_ALIASES.get(typed);
  if (exactAlias) {
    const resolved = resolveBookName(exactAlias, books);
    if (resolved) return resolved;
  }

  const matches = new Set<string>();
  books.forEach((book) => {
    if (foldBookKey(book.name).startsWith(typed)) matches.add(book.name);
  });
  FOLDED_BOOK_ALIASES.forEach((canonical, alias) => {
    if (!alias.startsWith(typed)) return;
    const resolved = resolveBookName(canonical, books);
    if (resolved) matches.add(resolved);
  });

  return matches.size === 1 ? [...matches][0] : null;
}

/**
 * The books a part-typed name could still become, in canon order — what the
 * picker lists when "jo" or "1 " fits several. Empty once one book is left:
 * that one gets the faint completion instead.
 */
function bookMatches(input: string, books: BibleBook[]): string[] {
  const typed = foldBookKey(input);
  /* A book still being typed: an optional leading book number, then letters. */
  if (!typed || !/^[1-3]?[a-z]*$/.test(typed)) return [];
  if (completeBookName(input, books)) return [];

  const matches = books
    .filter((book) => foldBookKey(book.name).startsWith(typed))
    .map((book) => book.name);
  /* An abbreviation can name a book whose translated name does not share the
     letters at all, so the aliases are asked too. */
  FOLDED_BOOK_ALIASES.forEach((canonical, alias) => {
    if (!alias.startsWith(typed)) return;
    const resolved = resolveBookName(canonical, books);
    if (resolved && !matches.includes(resolved)) matches.push(resolved);
  });
  return matches.slice(0, 8);
}

/** The letters the app would add after the caret — the faint preview that
    shows which book is about to be completed. A trailing space has already
    ended the word, so there is nothing left to preview. */
function bookCompletionSuffix(input: string, books: BibleBook[]) {
  const book = completeBookName(input, books);
  return book && input === input.trimEnd() ? book.slice(input.length) : '';
}

interface AnnotatedVerseTextProps {
  text: string;
  book?: string;
  showStrongs: boolean;
  enableHoverLookup?: boolean;
  isPinned?: boolean;
  activeStrongs?: string;
  onHoverStrongs?: (entry: WordStudyEntry | null, event?: React.MouseEvent) => void;
  onContextMenuStrongs?: (entry: WordStudyEntry, event: React.MouseEvent) => void;
  onClickStrongs?: (entry: WordStudyEntry, event: React.MouseEvent) => void;
}

function AnnotatedVerseText({
  text,
  book,
  showStrongs,
  enableHoverLookup = true,
  isPinned,
  activeStrongs,
  onHoverStrongs,
  onContextMenuStrongs,
  onClickStrongs,
}: AnnotatedVerseTextProps) {
  const tokens = useMemo(() => {
    if (!showStrongs) return [];
    return annotateTextWithStrongsSync(text, book);
  }, [text, book, showStrongs]);

  if (!showStrongs || tokens.length === 0) {
    return <span>{text}</span>;
  }

  return (
    <span>
      {tokens.map((t, idx) => {
        if (!t.strongs) return <span key={idx}>{t.word} </span>;
        const isActive = Boolean(activeStrongs && t.strongs && activeStrongs === t.strongs.strongs);
        return (
          <span key={idx} style={{ display: 'inline-flex', alignItems: 'baseline', gap: 2 }}>
            <span
              style={{ cursor: 'pointer' }}
              onMouseEnter={(e) => !isPinned && enableHoverLookup && onHoverStrongs?.(t.strongs!, e)}
              onMouseLeave={() => !isPinned && onHoverStrongs?.(null)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onContextMenuStrongs?.(t.strongs!, e);
              }}
            >
              {t.word}
            </span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: isActive ? '#ffffff' : '#FF5500',
                background: isActive ? '#FF5500' : 'transparent',
                border: isActive ? '1px solid #FF5500' : '1px solid transparent',
                borderRadius: 3,
                padding: '0 3px',
                cursor: 'pointer',
                marginLeft: 2,
                marginRight: 4,
                opacity: isActive ? 1 : 0.9,
                userSelect: 'none',
                boxShadow: isActive ? '0 0 6px rgba(255, 85, 0, 0.6)' : 'none',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => !isPinned && enableHoverLookup && onHoverStrongs?.(t.strongs!, e)}
              onMouseLeave={() => !isPinned && onHoverStrongs?.(null)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onContextMenuStrongs?.(t.strongs!, e);
              }}
              onClick={(e) => {
                e.stopPropagation();
                onClickStrongs?.(t.strongs!, e);
              }}
              title={isActive ? `Click to clear ${t.strongs.transliteration} (${t.strongs.strongs}) from display` : `Click to project / toggle ${t.strongs.transliteration} (${t.strongs.strongs}) • Right-click to pin lookup`}
            >
              {t.strongs.strongs}
            </span>
          </span>
        );
      })}
    </span>
  );
}

export function BiblePanel() {
  const { t } = useI18n();
  const projectScene = useAppStore((s) => s.projectScene);
  const currentScene = useAppStore((s) => s.display.currentScene);
  const previewScene = useAppStore((s) => s.display.previewScene);
  const setCurrentScene = useAppStore((s) => s.setCurrentScene);
  const setPreviewScene = useAppStore((s) => s.setPreviewScene);
  const addVerseToHistory = useAppStore((s) => s.addVerseToHistory);
  /* Translation management answers in the shared notice bar rather than a silent
     console line: a refused import or delete has to be visible to be fixable. */
  const pushNotice = useAppStore((s) => s.notify);
  const notify = (text: string, type: 'info' | 'warning' = 'info') =>
    pushNotice({ id: `bible-translations-${Date.now()}`, text, type, duration: 5, animation: 'slideDown' });
  const addToQueue = useAppStore((s) => s.addToQueue);
  const outputMode = useAppStore((s) => s.display.outputMode);
  const bibleOutputMode = useAppStore((s) => s.display.bibleOutputMode || 'fullscreen');
  const setBibleOutputMode = useAppStore((s) => s.setBibleOutputMode);
  const operatingMode = useAppStore((s) => s.display.mode);
  const activeTheme = useAppStore((s) => s.activeTheme);
  const currentBibleVersion = useAppStore((s) => s.currentBibleVersion);
  const setCurrentBibleVersion = useAppStore((s) => s.setCurrentBibleVersion);
  const updateTheme = useAppStore((s) => s.updateTheme);
  const isThemeFsLtLinked = useAppStore((s) => s.isThemeFsLtLinked);
  const toggleThemeFsLtLinked = useAppStore((s) => s.toggleThemeFsLtLinked);
  const setThemeBackground = useAppStore((s) => s.setThemeBackground);
  const openThemeStudio = useAppStore((s) => s.openThemeStudio);
  const fxSettings = useAppStore((s) => s.fxSettings);

  const currentBibleEffectiveBackground = useMemo(() => {
    const effTheme = resolveEffectiveTheme(activeTheme, 'bible') || activeTheme;
    return getBackgroundFromTheme(effTheme, bibleOutputMode);
  }, [activeTheme, bibleOutputMode]);

  const [isFxPopoverOpen, setIsFxPopoverOpen] = useState(false);
  const fxButtonRef = useRef<HTMLButtonElement>(null);

  const [versions, setVersions] = useState<BibleVersion[]>([]);
  const [books, setBooks] = useState<BibleBook[]>([]);
  /* The store's shared choice first, then where this dock was left, then the
     shipped default — so "Follow Bible" in Live follows the translation the
     operator picked here, in either window. */
  const [selectedVersion, setSelectedVersion] = useState(
    () => currentBibleVersion?.id || readBiblePosition().version || 'KJV',
  );
  const [secondaryVersion, setSecondaryVersion] = useState('ASV');
  const [dualVersion, setDualVersion] = useState(false);
  /* True when the second translation has no verse for the one on show. */
  /* The line shown when the second column is not simply this verse in another
     language: the verse is missing there, or it carries another number. */
  const [secondaryNotice, setSecondaryNotice] = useState('');
  const [dualLayout, setDualLayout] = useState<'vertical' | 'horizontal'>(activeTheme?.bibleOptions?.dualLayout || 'vertical');
  const [showManageTranslations, setShowManageTranslations] = useState(false);
  /** Which of the five fast-version slots the operator wants, in their order. */
  const [pinnedVersionIds, setPinnedVersionIds] = useState<string[] | null>(readPinnedVersions);
  const [isPinEditorOpen, setIsPinEditorOpen] = useState(false);
  const pinButtonRef = useRef<HTMLButtonElement | null>(null);
  const [editingVersionId, setEditingVersionId] = useState<string | null>(null);
  const [editVersionName, setEditVersionName] = useState('');
  const [editVersionAbbreviation, setEditVersionAbbreviation] = useState('');
  const [savingVersionLabel, setSavingVersionLabel] = useState(false);

  useEffect(() => {
    if (activeTheme?.bibleOptions?.dualLayout) {
      setDualLayout(activeTheme.bibleOptions.dualLayout);
    }
  }, [activeTheme?.bibleOptions?.dualLayout]);
  const [selectedBook, setSelectedBook] = useState(() => readBiblePosition().book || 'Genesis');
  const [chapter, setChapter] = useState(() => readBiblePosition().chapter || 1);
  const [query, setQuery] = useState('');
  /** Picker state for a part-typed book: which row is highlighted, which
      query the operator dismissed it with, and where it sits on screen. */
  const [bookPick, setBookPick] = useState(0);
  const [bookPickDismissed, setBookPickDismissed] = useState<string | null>(null);
  const [bookPickRect, setBookPickRect] = useState<{ left: number; bottom: number; width: number } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  /** Where the caret belongs once the completion's value has rendered. Applied
      only while the box still holds that value, so a later keystroke wins. */
  const pendingCaretRef = useRef<{ value: string; caret: number } | null>(null);
  const [mode, setMode] = useState<'text' | 'buttons'>('buttons');
  const [results, setResults] = useState<BibleSearchResult[]>([]);
  const [chapterVerses, setChapterVerses] = useState<BibleVerse[]>([]);
  const [highlightedVerse, setHighlightedVerse] = useState<number | null>(null);
  const [selectedVerseNumbers, setSelectedVerseNumbers] = useState<number[]>([]);
  const [lastClickedIndex, setLastClickedIndex] = useState<number | null>(null);
  const [pinned, setPinned] = useState<BibleVerse[]>([]);
  const [lexiconResult, setLexiconResult] = useState<WordStudyEntry | null>(null);
  const [showStrongs, setShowStrongs] = useState(false);
  const [enableHoverLookup, setEnableHoverLookup] = useState(true);
  const [hoveredStrongs, setHoveredStrongs] = useState<{ entry: WordStudyEntry; x: number; y: number; verse?: BibleVerse } | null>(null);
  const [pinnedStrongs, setPinnedStrongs] = useState<{ entry: WordStudyEntry; x: number; y: number; verse?: BibleVerse } | null>(null);
  const strongsPopoverRef = useRef<HTMLDivElement | null>(null);
  const [strongsPopoverPos, setStrongsPopoverPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const [pendingOverwrite, setPendingOverwrite] = useState<{
    versionId: string;
    versionName: string;
    filePath: string;
  } | null>(null);
  /** Where the navigation bar (top) and search/output bar (bottom) sit. */
  const { position: topBarPosition, move: moveTopBar } = useBarPosition('bsp_bibleTopBarPosition', 'top');
  const { position: bottomBarPosition, move: moveBottomBar } = useBarPosition('bsp_bibleBottomBarPosition', 'bottom');
  const [showGridPicker, setShowGridPicker] = useState(false);
  const [showBgPicker, setShowBgPicker] = useState(false);
  const bgPickerRef = useRef<HTMLButtonElement>(null);
  const [isLoading, setIsLoading] = useState(false);
  const searchTimerRef = useRef<number | null>(null);
  /* Only the newest chapter read may take the body. A click and a spoken
     reference can both be in flight, and the slower, older reply used to land
     last — the header showed the new chapter over the previous one's verses. */
  const chapterLoadSeqRef = useRef(0);
  /* Search results belong to the text in the box, not to whichever reply
     arrives last. */
  const searchSeqRef = useRef(0);
  /* The scroll-to-verse retry chain: cancelled by the next jump and on close. */
  const focusVerseTimerRef = useRef<number | null>(null);

  const reloadVersions = async (selectVersionId?: string) => {
    try {
      const loaded = await window.BSP?.bible?.getVersions();
      if (loaded && loaded.length) {
        setVersions(loaded);
        if (selectVersionId) {
          setSelectedVersion(selectVersionId);
        }
      }
    } catch (_) {}
  };

  const handlePickImport = async (filePathsToImport?: string[]) => {
    try {
      setImporting(true);
      let paths = filePathsToImport;
      if (!paths || !paths.length) {
        const picked = await window.BSP?.bible?.pick();
        if (picked && picked.ok && picked.filePaths && picked.filePaths.length) {
          paths = picked.filePaths;
        }
      }
      if (!paths || !paths.length) return;

      for (const filePath of paths) {
        const res = await window.BSP?.bible?.importFile({ filePath });
        if (res && res.ok === false) {
          notify(res.error || 'Could not import that Bible file.', 'warning');
          continue;
        }
        if (res && res.exists) {
          setPendingOverwrite({
            versionId: res.versionId || 'BIBLE',
            versionName: res.versionName || res.versionId || 'Translation',
            filePath,
          });
          break;
        }
        if (res && res.imported && res.versionId) {
          await reloadVersions(res.versionId);
        }
      }
    } catch (err) {
      console.error('Bible import failed:', err);
    } finally {
      setImporting(false);
    }
  };

  const handleConfirmOverwrite = async () => {
    if (!pendingOverwrite) return;
    try {
      setImporting(true);
      const res = await window.BSP?.bible?.importFile({
        filePath: pendingOverwrite.filePath,
        overwrite: true,
      });
      if (res && res.ok && res.versionId) {
        await reloadVersions(res.versionId);
      } else if (res && res.ok === false) {
        notify(res.error || 'Could not replace that translation.', 'warning');
      }
    } catch (err) {
      console.error('Bible overwrite failed:', err);
    } finally {
      setPendingOverwrite(null);
      setImporting(false);
    }
  };

  /* A half-finished rename must not survive the dialog: reopening it used to
     land straight back in the edit row the last Close walked away from. */
  const closeManageTranslations = () => {
    setShowManageTranslations(false);
    setEditingVersionId(null);
  };

  const beginEditVersion = (version: BibleVersion) => {
    setEditingVersionId(version.id);
    setEditVersionName(version.name);
    setEditVersionAbbreviation(version.abbreviation);
  };

  const handleSaveVersionLabel = async (version: BibleVersion, reset = false) => {
    if (savingVersionLabel) return;
    setSavingVersionLabel(true);
    try {
      const res = await window.BSP?.bible?.updateVersion?.({
        versionId: version.id,
        name: reset ? '' : editVersionName,
        abbreviation: reset ? '' : editVersionAbbreviation,
      });
      if (!res || res.ok === false) {
        notify(res?.error || 'Could not rename that translation.', 'warning');
        return;
      }
      if (res.versions) setVersions(res.versions);
      setEditingVersionId(null);
      notify(reset
        ? `Restored the name the file gives ${version.id}.`
        : `Renamed ${version.id} to "${editVersionName.trim() || editVersionAbbreviation.trim()}".`);
    } catch (err) {
      console.error('Bible label save failed:', err);
      notify('Could not rename that translation.', 'warning');
    } finally {
      setSavingVersionLabel(false);
    }
  };

  const handleDeleteVersion = async (versionId: string) => {
    try {
      const res = await window.BSP?.bible?.deleteVersion(versionId);
      if (res && res.ok) {
        await reloadVersions('KJV');
        if (res.removedUserCopyOnly) {
          notify(`Removed your imported copy of ${versionId}; the built-in text stays.`);
        }
        return;
      }
      /* A refused delete used to look like a dead button: the reason was
         discarded and nothing on screen changed. */
      notify(res?.error || 'Could not remove that translation.', 'warning');
    } catch (err) {
      console.error('Failed to remove Bible translation:', err);
      notify('Could not remove that translation.', 'warning');
    }
  };
  /* Keyed by reference, not verse number: search results span books, so verse
     numbers collide and the wrong row would be scrolled to. */
  const verseRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const currentVersion = versions.find((v) => v.id === selectedVersion);
  const versionOptions = useMemo(() => (versions.length ? versions : FALLBACK_VERSIONS), [versions]);

  /* The five the bar offers, in the operator's order. A translation deleted
     since it was pinned drops out instead of leaving a dead pill behind. */
  const pinnedVersions = useMemo(() => {
    const byId = new Map(versionOptions.map((version) => [version.id, version]));
    const ids = pinnedVersionIds ?? versionOptions.slice(0, PIN_SLOTS).map((version) => version.id);
    return ids
      .map((id) => byId.get(id))
      .filter((version): version is BibleVersion => Boolean(version))
      .slice(0, PIN_SLOTS);
  }, [pinnedVersionIds, versionOptions]);

  const savePinnedVersions = (ids: string[]) => {
    const next = ids.slice(0, PIN_SLOTS);
    setPinnedVersionIds(next);
    storePinnedVersions(next);
  };
  const pinVersion = (id: string) => {
    if (pinnedVersions.length >= PIN_SLOTS) return;
    if (pinnedVersions.some((version) => version.id === id)) return;
    savePinnedVersions([...pinnedVersions.map((version) => version.id), id]);
  };
  const unpinVersion = (id: string) => {
    savePinnedVersions(pinnedVersions.filter((version) => version.id !== id).map((version) => version.id));
  };
  const movePin = (index: number, delta: number) => {
    const ids = pinnedVersions.map((version) => version.id);
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    savePinnedVersions(ids);
  };

  /* Memoized because it is an effect dependency. Rebuilding the fallback list
     on every render gave it a new identity each time, so the search effect
     below re-ran, called setResults([]) with a fresh empty array — never
     Object.is-equal to the last one — and re-rendered, forever. The app burned
     a core from launch until the book list arrived, and indefinitely if it
     never did. */
  const bookOptions = useMemo(
    () => (books.length ? books : FALLBACK_BOOKS.map((name) => ({ name, chapters: 1 }))),
    [books],
  );

  /** The term the result rows highlight — empty while browsing a chapter. */
  const searchTerm = results.length ? normalizeSearchText(query).trim() : '';

  /** Faint completion after the typed book name, e.g. "Ecc" + "clesiastes". */
  const bookGhost = useMemo(() => bookCompletionSuffix(query, bookOptions), [query, bookOptions]);

  /** Books the typed prefix still fits, when it fits more than one. */
  const bookChoices = useMemo(() => bookMatches(query, bookOptions), [query, bookOptions]);
  const showBookChoices = bookChoices.length > 0 && bookPickDismissed !== query;

  useEffect(() => {
    setBookPick(0);
  }, [bookChoices]);

  useEffect(() => {
    const pending = pendingCaretRef.current;
    const input = searchInputRef.current;
    if (!pending || !input || input.value !== pending.value) return;
    pendingCaretRef.current = null;
    input.selectionStart = input.selectionEnd = Math.min(pending.caret, pending.value.length);
  }, [query]);

  /* Drawn in a portal above the bar, so the dock's own scroll area cannot
     clip it — this box sits at the bottom edge of the panel. */
  useEffect(() => {
    if (!showBookChoices) return;
    const measure = () => {
      const input = searchInputRef.current;
      if (!input) return;
      const rect = input.getBoundingClientRect();
      setBookPickRect({
        left: rect.left,
        bottom: window.innerHeight - rect.top + 4,
        width: rect.width,
      });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [showBookChoices, bookChoices]);

  /**
   * A whole-reference hit is as good as it gets; past that the backend has
   * already ranked the list, so position stands in for confidence.
   */
  function confidenceFor(verse: BibleVerse, index: number) {
    if (!searchTerm) return 0;
    return verse.reference.toLowerCase().includes(searchTerm.toLowerCase())
      ? 99
      : Math.max(70, 95 - index);
  }

  useEffect(() => {
    window.BSP?.bible?.getVersions()
      .then((loaded) => {
        setVersions(loaded);
        const first = loaded.find((v) => v.id === selectedVersion) || loaded[0];
        if (first) setBooks(first.books || []);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    window.BSP?.bible?.getBooks(selectedVersion).then((loadedBooks) => {
      setBooks(loadedBooks);
      if (loadedBooks && loadedBooks.length > 0) {
        setSelectedBook((prevBook) => {
          if (!prevBook) return loadedBooks[0].name;

          const exact = loadedBooks.find((b) => b.name === prevBook);
          if (exact) return exact.name;

          const prevIndex = books.findIndex((b) => b.name === prevBook);
          if (prevIndex !== -1 && loadedBooks[prevIndex]) {
            return loadedBooks[prevIndex].name;
          }

          const alias = BOOK_ALIASES[prevBook.toLowerCase()] || BOOK_ALIASES[prevBook.toLowerCase().replace(/\s+/g, '')];
          if (alias) {
            const aliasIndex = FALLBACK_BOOKS.findIndex((fb) => fb.toLowerCase() === alias.toLowerCase());
            if (aliasIndex !== -1 && loadedBooks[aliasIndex]) {
              return loadedBooks[aliasIndex].name;
            }
          }

          return loadedBooks[0]?.name || prevBook;
        });
      }
    }).catch(() => {});
  }, [selectedVersion]);

  useEffect(() => {
    loadChapter();
  }, [selectedVersion, selectedBook, chapter]);

  /* Where the dock is, kept for the next window that opens it, and the
     translation announced to the store — live "Follow Bible" reads the store,
     so picking a translation here has to reach it. */
  useEffect(() => {
    storeBiblePosition({ version: selectedVersion, book: selectedBook, chapter });
    if (versions.length === 0) return;
    const chosen = versions.find((v) => v.id === selectedVersion);
    if (chosen && currentBibleVersion?.id !== chosen.id) setCurrentBibleVersion(chosen);
  }, [selectedVersion, selectedBook, chapter, versions, currentBibleVersion?.id, setCurrentBibleVersion]);

  useEffect(() => {
    const normalized = normalizeSearchText(query);
    if (!normalized) {
      setResults([]);
      setLexiconResult(null);
      setHighlightedVerse(null);
      return;
    }

    window.BSP?.lexicon?.lookup(normalized).then((res) => {
      setLexiconResult(res);
    }).catch(() => {});

    let cancelled = false;

    const searchKeywords = () => {
      setHighlightedVerse(null);
      const referenceLike = /^.+?\s+\d+(?::\d*(?:-\d*)?)?$/u.test(normalized);
      const shouldSearch = normalized.length >= 2 && (referenceLike || normalized.split(/\s+/).some((token) => token.length >= 2));

      if (searchTimerRef.current) {
        window.clearTimeout(searchTimerRef.current);
        searchTimerRef.current = null;
      }

      if (!shouldSearch) {
        setResults([]);
        return;
      }

      const delay = normalized.includes(':') ? 0 : 120;
      searchTimerRef.current = window.setTimeout(() => {
        void runSearch(query);
        searchTimerRef.current = null;
      }, delay);
    };

    /* The service owns the reference grammar, so a passage it understands — a
       chapter range like "Ps 23-24" included — opens here instead of being
       searched for as text. */
    void (async () => {
      const ref = (await parseViaService(query, selectedVersion))?.reference || null;
      if (cancelled) return;
      if (!ref) {
        searchKeywords();
        return;
      }
      if (ref.book !== selectedBook) setSelectedBook(ref.book);
      if (ref.chapter !== chapter) setChapter(ref.chapter);
      const { start, end, spans } = referenceBounds(ref);
      /* A passage that runs into the next chapter opens where it starts; within
         one chapter the verses it names are selected; a bare chapter is a place
         to read, with nothing selected. */
      let selection: number[] = [];
      if (ref.chapterEnd > ref.chapter) selection = [start];
      else if (spans) selection = Array.from({ length: end - start + 1 }, (_, i) => start + i);
      else if (ref.verseGiven) selection = [start];
      setSelectedVerseNumbers(selection);
      setHighlightedVerse(selection.length ? start : null);
      setResults([]);
    })();

    return () => {
      cancelled = true;
      if (searchTimerRef.current) {
        window.clearTimeout(searchTimerRef.current);
        searchTimerRef.current = null;
      }
    };
  }, [query, selectedVersion]);

  useEffect(() => {
    if (!highlightedVerse) return;
    const target = chapterVerses.find((v) => v.verse === highlightedVerse);
    if (target) verseRefs.current[target.reference]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlightedVerse, chapterVerses]);

  function navigateToVerse(verse: BibleVerse) {
    if (verse.book && verse.chapter) {
      if (selectedBook !== verse.book) setSelectedBook(verse.book);
      if (chapter !== verse.chapter) setChapter(verse.chapter);
      setHighlightedVerse(verse.verse);
      setSelectedVerseNumbers([verse.verse]);
      setResults([]);
      setQuery('');
    }
  }

  const selectedChapterCount = useMemo(() => {
    if (!selectedBook) return 0;
    return bookOptions.find((b) => b.name === selectedBook)?.chapters || 1;
  }, [bookOptions, selectedBook]);

  async function loadChapter() {
    if (!window.BSP?.bible) return;
    if (!selectedBook || !chapter) {
      setChapterVerses([]);
      return;
    }
    await fetchChapter(selectedVersion, selectedBook, chapter);
  }

  /**
   * Reads a chapter and keeps it only if it is the newest read asked for.
   *
   * Returns the verses it applied, or null when a newer read replaced it or
   * the read failed. A failed read keeps the rows that are already on screen
   * instead of blanking the dock — a chapter that went empty on one refused
   * call never came back until the operator moved to another book.
   */
  async function fetchChapter(versionId: string, book: string, targetChapter: number) {
    if (!window.BSP?.bible) return null;
    const seq = ++chapterLoadSeqRef.current;
    const verses = await window.BSP.bible
      .getChapter({ versionId, book, chapter: targetChapter })
      .catch(() => null);
    if (seq !== chapterLoadSeqRef.current) return null;
    if (!verses) return null;
    setChapterVerses(verses);
    return verses;
  }

  /** Every verse a parsed reference covers, across the chapters a range spans. */
  async function passageVerses(ref: BibleReference) {
    if (!window.BSP?.bible) return [];
    const { start, end } = referenceBounds(ref);
    const verses: BibleVerse[] = [];
    for (let target = ref.chapter; target <= ref.chapterEnd; target += 1) {
      const loaded = await window.BSP.bible.getChapter({
        versionId: selectedVersion,
        book: ref.book,
        chapter: target,
      }).catch(() => []);
      (loaded || []).forEach((verse) => {
        if (target === ref.chapter && verse.verse < start) return;
        if (target === ref.chapterEnd && verse.verse > end) return;
        verses.push(verse);
      });
    }
    return verses;
  }

  async function runSearch(nextQuery = query) {
    if (!window.BSP?.bible) return [];
    const seq = ++searchSeqRef.current;
    setIsLoading(true);
    const found = await window.BSP.bible.search({
      versionId: selectedVersion,
      query: nextQuery,
      limit: 200,
      book: '',
    }).catch(() => []);
    /* A slow reply for "joh" must not replace the list under "john 3". */
    if (seq !== searchSeqRef.current) return found;
    setResults(found);
    setIsLoading(false);
    return found;
  }

  /** Fetches the same reference in the comparison translation, if one is selected. */
  async function fetchSecondary(verse: BibleVerse, customVer?: string, isDualActive = dualVersion) {
    if (!isDualActive) return undefined;
    const verToFetch = customVer || secondaryVersion;
    const secondary = await window.BSP?.bible?.search({ versionId: verToFetch, query: verse.reference, limit: 1 }).catch(() => []);
    const second = secondary?.[0];
    if (!second) return undefined;
    /* The number is the one the fetched row carries, not the primary's: the two
       translations can number the same passage differently, and the second
       column must print its own verse's number. See shared/dual-verse.cjs. */
    return { text: second.text, reference: second.reference, version: verToFetch, verse: secondaryVerseNumber(second) };
  }

  const visibleVerses = results.length ? results : chapterVerses;

  /** Whatever the operator is on right now — live wins, else what's staged. */
  const activeReference = currentScene?.type === 'bible'
    ? currentScene.name
    : previewScene?.type === 'bible'
      ? previewScene.name
      : '';

  /* Set when a step crosses a chapter boundary; consumed once the new
     chapter's verses arrive, to project the one at that end. */
  const pendingEdgeRef = useRef<'first' | 'last' | null>(null);

  useEffect(() => {
    if (!pendingEdgeRef.current || chapterVerses.length === 0) return;
    const edge = pendingEdgeRef.current;
    pendingEdgeRef.current = null;
    const verse = edge === 'first' ? chapterVerses[0] : chapterVerses[chapterVerses.length - 1];
    if (verse) void sendVerse(verse, { direct: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterVerses]);

  /* Stepping with the chevrons or the arrow keys walks past the bottom of the
     list, so the row that just went live has to be brought back into view. */
  useEffect(() => {
    if (!activeReference) return;
    verseRefs.current[activeReference]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [activeReference, visibleVerses]);

  /* Placed after it is measured. The card's own height decides whether it opens
     downward or upward, so a lookup from a verse at the bottom of the window is
     not cut off there — the old 480px guess both misplaced short cards and
     pushed tall ones past the bottom edge. */
  useLayoutEffect(() => {
    if (!pinnedStrongs && !hoveredStrongs) {
      setStrongsPopoverPos(null);
      return;
    }
    const el = strongsPopoverRef.current;
    if (!el) return;
    const anchor = pinnedStrongs || hoveredStrongs!;
    const margin = 12;
    /* One cap, used both to place the card and to size it. */
    const maxHeight = Math.min(600, window.innerHeight - margin * 2);
    const h = Math.min(el.offsetHeight || 0, maxHeight);
    const w = 360;
    const left = Math.max(margin, Math.min(anchor.x + 12, window.innerWidth - w - margin));
    const top = window.innerHeight - (anchor.y + 12) - margin >= h
      ? Math.max(margin, Math.min(anchor.y + 12, window.innerHeight - h - margin))
      : Math.max(margin, anchor.y - h - 12);
    setStrongsPopoverPos({ top, left, maxHeight });
  }, [pinnedStrongs, hoveredStrongs]);

  /* ESC key unpins / closes the pinned Lexicon lookup popover card */
  useEffect(() => {
    if (!pinnedStrongs) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPinnedStrongs(null);
        setHoveredStrongs(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pinnedStrongs]);

  /* When Strong's mode is toggled, preserve focus on highlighted/active verse (e.g. Gen 1:9) */
  useEffect(() => {
    let targetRef: string | null = null;
    if (highlightedVerse) {
      const v = chapterVerses.find((item) => item.verse === highlightedVerse);
      if (v) targetRef = v.reference;
    }
    if (!targetRef && activeReference) {
      targetRef = activeReference;
    }
    if (!targetRef && selectedVerseNumbers.length > 0) {
      const v = chapterVerses.find((item) => item.verse === selectedVerseNumbers[0]);
      if (v) targetRef = v.reference;
    }

    if (targetRef) {
      const refToScroll = targetRef;
      const timer = window.setTimeout(() => {
        verseRefs.current[refToScroll]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [showStrongs]);

  /* The verse the panel should be sitting on is named by a reference, and the
     chapter it belongs to may still be loading when the request arrives — the
     row cannot be scrolled to before it exists. One scroll on a fixed timer is
     a race the load can win on a slow chapter, which left the panel at the top
     of the right chapter instead of on the verse; asking again until the row is
     there lands it on the verse. */
  function focusVerseRow(reference: string, attempt = 0) {
    /* The newest jump cancels the older one's chain: two moves in a row used to
       leave both scrolling, with the older one able to settle last. */
    if (focusVerseTimerRef.current) {
      window.clearTimeout(focusVerseTimerRef.current);
      focusVerseTimerRef.current = null;
    }
    const row = verseRefs.current[reference];
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (attempt >= 12) return;
    focusVerseTimerRef.current = window.setTimeout(() => {
      focusVerseTimerRef.current = null;
      focusVerseRow(reference, attempt + 1);
    }, 60);
  }

  /* A row can still be pending when the dock closes; its timer belongs to the
     closed panel. */
  useEffect(() => () => {
    if (focusVerseTimerRef.current) window.clearTimeout(focusVerseTimerRef.current);
    focusVerseTimerRef.current = null;
  }, []);

  /* Sync from Live Scripture: when a best match / verse is detected or displayed,
     load that book and chapter in the Bible window and focus/highlight the verse */
  useEffect(() => {
    const handleSync = async (event: Event) => {
      const customEvent = event as CustomEvent<{ book?: string; chapter?: number; verse?: number; version?: string }>;
      const detail = customEvent.detail;
      if (!detail?.book || !detail?.chapter) return;

      const rawBook = detail.book.trim();
      const norm = normalizeSearchText(rawBook).toLowerCase().replace(/\s+/g, '');
      const matched =
        bookOptions.find((b) => {
          const bNorm = normalizeSearchText(b.name).toLowerCase().replace(/\s+/g, '');
          return bNorm === norm || b.name.toLowerCase() === rawBook.toLowerCase();
        }) ||
        bookOptions.find((b) => {
          const alias = BOOK_ALIASES[rawBook.toLowerCase().replace(/\s+/g, '')];
          return alias && b.name.toLowerCase() === alias.toLowerCase();
        });

      const bookName = matched ? matched.name : rawBook;
      /* The chapter is read in the version the move names, so the dock has to
         say so too — otherwise the body was the detected translation under a
         pill that named the operator's, and the next load flipped it back. */
      const knownVersion = detail.version && versions.some((v) => v.id === detail.version);
      const targetVersion = knownVersion ? (detail.version as string) : selectedVersion;
      if (targetVersion !== selectedVersion) setSelectedVersion(targetVersion);

      /* A detection follows the live verse, and it used to take the search box
         with it: every hit reset the panel to the detected chapter, so a
         reference being typed was wiped mid-word while Live Scripture ran — the
         panel moved the ground under the operator's hands. The chapter still
         moves underneath, because following live is the point, but while the
         operator is in the box what they typed and the results it produced stay
         until they take a verse or clear it themselves. */
      const typing = document.activeElement === searchInputRef.current;
      setSelectedBook(bookName);
      setChapter(detail.chapter);
      if (!typing) {
        setQuery('');
        setResults([]);
      }
      setShowGridPicker(false);

      if (window.BSP?.bible) {
        /* The same guarded read the effect uses, so a move made either way
           obeys one rule: the newest wins. It may return null when the
           chapter change has already started a newer read of its own; the
           highlight and the scroll still belong to this move, and the retry
           chain waits for the rows. */
        const verses = await fetchChapter(targetVersion, bookName, detail.chapter);
        const vNum = detail.verse != null ? detail.verse : (verses && verses.length > 0 ? verses[0].verse : null);
        if (vNum != null) {
          setHighlightedVerse(vNum);
          setSelectedVerseNumbers([vNum]);
          focusVerseRow(`${bookName} ${detail.chapter}:${vNum}`);
        }
      }
    };

    window.addEventListener('bsp:sync-bible', handleSync);
    return () => window.removeEventListener('bsp:sync-bible', handleSync);
  }, [bookOptions, selectedVersion, versions]);

  function bibleSceneId(verse: BibleVerse, isDual = dualVersion, secVer = secondaryVersion, layout = dualLayout) {
    return isDual
      ? `bible-${verse.version}-${verse.reference}-dual-${secVer}-${layout}`.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9:._/-]/g, '')
      : `bible-${verse.version}-${verse.reference}`.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9:._/-]/g, '');
  }

  async function sendVerse(
    verse: BibleVerse,
    opts: { direct?: boolean; forceUpdate?: boolean } = {},
    customSecondaryVer?: string,
    overrideDual?: boolean,
    overrideLayout?: 'vertical' | 'horizontal'
  ) {
    const isDualActive = overrideDual !== undefined ? overrideDual : dualVersion;
    const layoutToUse = overrideLayout !== undefined ? overrideLayout : dualLayout;
    const secVerToUse = customSecondaryVer || secondaryVersion;
    const secondaryVerse = isDualActive ? await fetchSecondary(verse, secVerToUse, isDualActive) : undefined;
    /* A passage the other translation does not have, and a verse it numbers
       differently, are both said so rather than left to be spotted on the
       congregation screen. */
    setSecondaryNotice(isDualActive ? secondaryDriftNotice(secondaryDrift(verse.verse, secondaryVerse)) : '');
    const sceneId = bibleSceneId(verse, isDualActive, secVerToUse, layoutToUse);
    const goesLive = opts.direct || operatingMode === 'basic';
    const activeScene = goesLive ? currentScene : previewScene;

    if (!opts.forceUpdate && activeScene?.id === sceneId) {
      if (goesLive) {
        setCurrentScene(null);
        setPreviewScene(null);
      } else {
        setPreviewScene(null);
      }
      return;
    }
    const primaryVer = verse.version || selectedVersion;
    const secondaryVer = secondaryVerse?.version || secVerToUse;
    const verseText = `${toSuperscript(verse.verse)}\u00A0${verse.text}`;
    const scene: Scene = {
      id: sceneId,
      name: verse.reference,
      type: 'bible',
      background: undefined,
      content: {
        text: verseText,
        reference: `${verse.reference} (${versionLabelFor(primaryVer, versions)})`,
        version: primaryVer,
        dualLayout: isDualActive ? layoutToUse : undefined,
        secondaryVerse: secondaryVerse
          ? {
              ...secondaryVerse,
              text: `${toSuperscript(secondaryVerseNumber(secondaryVerse) ?? verse.verse)}\u00A0${secondaryVerse.text}`,
              reference: `${secondaryVerse.reference || verse.reference} (${versionLabelFor(secondaryVer, versions)})`,
              version: secondaryVer,
            }
          : undefined,
      },
      transition: {
        type: fxSettings.transitionType,
        duration: fxSettings.duration,
        easing: 'ease',
        animateBackground: fxSettings.animateBackground,
      },
      animateBackground: fxSettings.animateBackground,
    };
    addVerseToHistory(verse);
    projectScene(scene, { direct: opts.direct });
  }

  function handleDualLayoutToggle(nextLayout: 'vertical' | 'horizontal') {
    setDualLayout(nextLayout);
    if (activeTheme?.id) {
      updateTheme(activeTheme.id, {
        bibleOptions: {
          ...(activeTheme.bibleOptions || {}),
          dualLayout: nextLayout,
        },
      });
    }
    if (operatingMode === 'basic' && currentScene?.type === 'bible' && dualVersion) {
      const activeRef = currentScene.name;
      const visibleVerses = results.length ? results : chapterVerses;
      const activeVerse = visibleVerses.find((v) => v.reference === activeRef || activeRef.includes(v.reference));
      if (activeVerse) {
        void sendVerse(activeVerse, { direct: true, forceUpdate: true }, undefined, true, nextLayout);
      } else if (currentScene.content) {
        const updatedDualScene: Scene = {
          ...currentScene,
          content: {
            ...currentScene.content,
            dualLayout: nextLayout,
          },
        };
        projectScene(updatedDualScene, { direct: true });
      }
    }
  }

  function handleDualVersionToggle(isDual: boolean) {
    setDualVersion(isDual);
    // In Basic Mode, switching between Single and Dual Version immediately updates the live display output.
    // In Studio Mode, the live display output is held until the operator selects/projects.
    if (operatingMode === 'basic' && currentScene?.type === 'bible') {
      const activeRef = currentScene.name;
      const visibleVerses = results.length ? results : chapterVerses;
      const activeVerse = visibleVerses.find((v) => v.reference === activeRef || activeRef.includes(v.reference));
      if (activeVerse) {
        void sendVerse(activeVerse, { direct: true, forceUpdate: true }, undefined, isDual);
      } else if (currentScene.content) {
        if (!isDual) {
          const singleScene: Scene = {
            ...currentScene,
            id: `bible-${currentScene.content.version || selectedVersion}-${currentScene.name}`,
            background: undefined,
            transition: {
              type: fxSettings.transitionType,
              duration: fxSettings.duration,
              easing: 'ease',
              animateBackground: fxSettings.animateBackground,
            },
            animateBackground: fxSettings.animateBackground,
            content: {
              ...currentScene.content,
              secondaryVerse: undefined,
              dualLayout: undefined,
            },
          };
          projectScene(singleScene, { direct: true });
        } else {
          void (async () => {
            const secVerToUse = secondaryVersion;
            const dummyVerse: BibleVerse = { chapter: 1, verse: 1, text: '', book: '', reference: currentScene.name, version: currentScene.content?.version || selectedVersion };
            const sec = await fetchSecondary(dummyVerse, secVerToUse, true);
            const dualScene: Scene = {
              ...currentScene,
              id: `bible-${currentScene.content?.version || selectedVersion}-${currentScene.name}-dual-${secVerToUse}-${dualLayout}`,
              background: undefined,
              transition: {
                type: fxSettings.transitionType,
                duration: fxSettings.duration,
                easing: 'ease',
                animateBackground: fxSettings.animateBackground,
              },
              animateBackground: fxSettings.animateBackground,
              content: {
                ...currentScene.content,
                dualLayout: dualLayout,
                secondaryVerse: sec
                  ? {
                      ...sec,
                      text: sec.text,
                      reference: `${sec.reference || currentScene.name} (${versionLabelFor(secVerToUse, versions)})`,
                      version: secVerToUse,
                    }
                  : undefined,
              },
            };
            projectScene(dualScene, { direct: true });
          })();
        }
      }
    }
  }

  const handleVersionChange = async (val: string) => {
    setSelectedVersion(val);
    const bibleOptions = activeTheme?.bibleOptions;
    if (bibleOptions?.versionSwitchUpdatesOutput !== false && operatingMode === 'basic' && currentScene?.type === 'bible') {
      const activeRef = currentScene.name;
      const refMatch = activeRef.match(/^((?:\d\s+)?[A-Za-zÀ-ÿ\s]+?)\s+(\d+)[:](\d+)/);
      if (refMatch) {
        const book = refMatch[1].trim();
        const chapterNum = parseInt(refMatch[2], 10);
        const verseNum = parseInt(refMatch[3], 10);
        try {
          const res = await window.BSP?.bible?.getChapter?.({ versionId: val, book, chapter: chapterNum });
          const target = Array.isArray(res) ? res.find((v: BibleVerse) => v.verse === verseNum) : undefined;
          if (target) {
            void sendVerse(target, { direct: true, forceUpdate: true });
          }
        } catch (_) {}
      }
    }
  };

  const handleSecondaryVersionChange = async (val: string) => {
    setSecondaryVersion(val);
    const bibleOptions = activeTheme?.bibleOptions;
    if (dualVersion && bibleOptions?.versionSwitchUpdatesOutput !== false && operatingMode === 'basic' && currentScene?.type === 'bible') {
      const activeRef = currentScene.name;
      const refMatch = activeRef.match(/^((?:\d\s+)?[A-Za-zÀ-ÿ\s]+?)\s+(\d+)[:](\d+)/);
      if (refMatch) {
        const book = refMatch[1].trim();
        const chapterNum = parseInt(refMatch[2], 10);
        const verseNum = parseInt(refMatch[3], 10);
        try {
          const res = await window.BSP?.bible?.getChapter?.({ versionId: selectedVersion, book, chapter: chapterNum });
          const target = Array.isArray(res) ? res.find((v: BibleVerse) => v.verse === verseNum) : undefined;
          if (target) {
            void sendVerse(target, { direct: true, forceUpdate: true }, val, true);
          }
        } catch (_) {}
      }
    }
  };

  async function sendVerses(verses: BibleVerse[], opts: { direct?: boolean } = {}) {
    if (!verses || verses.length === 0) return;
    if (verses.length === 1) return sendVerse(verses[0], opts);

    /* Chapter before verse: a passage that spans chapters would otherwise sort
       24:1 ahead of 23:20 and send its text out of order. */
    const sorted = [...verses].sort((a, b) => (a.chapter - b.chapter) || (a.verse - b.verse));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];

    const isSingleBookChapter = sorted.every((v) => v.book === first.book && v.chapter === first.chapter);
    let refTitle = '';
    if (isSingleBookChapter) {
      const isContiguous = last.verse - first.verse === sorted.length - 1;
      if (isContiguous) {
        refTitle = `${first.book} ${first.chapter}:${first.verse}–${last.verse}`;
      } else {
        refTitle = `${first.book} ${first.chapter}:${sorted.map((v) => v.verse).join(',')}`;
      }
    } else {
      refTitle = `${first.reference} – ${last.reference}`;
    }

    const combinedText = sorted.map((v) => `${toSuperscript(v.verse)}\u00A0${v.text}`).join('\n\n');

    let secondaryVerseObj: { text: string; reference: string; version: string } | undefined = undefined;
    if (dualVersion) {
      const secondaryList = await Promise.all(sorted.map((v) => fetchSecondary(v)));
      const validSecondary = secondaryList.filter(Boolean);
      if (validSecondary.length > 0) {
        const combinedSecText = sorted
          .map((v, i) => {
            const sec = secondaryList[i];
            return sec ? `${toSuperscript(v.verse)}\u00A0${sec.text}` : `${toSuperscript(v.verse)}\u00A0${v.text}`;
          })
          .join('\n\n');
        secondaryVerseObj = {
          text: combinedSecText,
          reference: `${refTitle} (${secondaryVersion})`,
          version: secondaryVersion,
        };
      }
    }

    const primaryVer = first.version || selectedVersion;
    const sceneId = `bible-${primaryVer}-${refTitle}`.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9:._/-]/g, '');

    const goesLive = opts.direct || operatingMode === 'basic';
    const activeScene = goesLive ? currentScene : previewScene;
    if (activeScene?.id === sceneId) {
      if (goesLive) {
        setCurrentScene(null);
        setPreviewScene(null);
      } else {
        setPreviewScene(null);
      }
      return;
    }

    const scene: Scene = {
      id: sceneId,
      name: refTitle,
      type: 'bible',
      background: undefined,
      content: {
        text: combinedText,
        reference: `${refTitle} (${versionLabelFor(primaryVer, versions)})`,
        version: primaryVer,
        secondaryVerse: secondaryVerseObj,
      },
      transition: {
        type: fxSettings.transitionType,
        duration: fxSettings.duration,
        easing: 'ease',
        animateBackground: fxSettings.animateBackground,
      },
      animateBackground: fxSettings.animateBackground,
    };

    addVerseToHistory(first);
    projectScene(scene, { direct: opts.direct });
  }

  const handleRowClick = (verse: BibleVerse, index: number, e: React.MouseEvent, isDoubleClick = false) => {
    const isSearchResult = results.length > 0;
    const list = isSearchResult ? results : chapterVerses;

    if (isSearchResult && verse.book && verse.chapter) {
      setSelectedBook(verse.book);
      setChapter(verse.chapter);
      setHighlightedVerse(verse.verse);
      setSelectedVerseNumbers([verse.verse]);
      setResults([]);
      setQuery('');
    }

    if (e.shiftKey && lastClickedIndex !== null) {
      const start = Math.min(lastClickedIndex, index);
      const end = Math.max(lastClickedIndex, index);
      const range = list.slice(start, end + 1);
      setSelectedVerseNumbers(range.map((v) => v.verse));
      void sendVerses(range, { direct: isDoubleClick });
    } else if (e.metaKey || e.ctrlKey) {
      const isSelected = selectedVerseNumbers.includes(verse.verse);
      const nextNums = isSelected
        ? selectedVerseNumbers.filter((n) => n !== verse.verse)
        : [...selectedVerseNumbers, verse.verse];
      setSelectedVerseNumbers(nextNums);
      const range = list.filter((v) => nextNums.includes(v.verse));
      void sendVerses(range, { direct: isDoubleClick });
      setLastClickedIndex(index);
    } else {
      setLastClickedIndex(index);
      setSelectedVerseNumbers([verse.verse]);
      if (isDoubleClick) {
        void sendVerse(verse, { direct: true });
      } else {
        void sendVerse(verse);
      }
    }
  };

  /**
   * Crosses into the neighbouring chapter, projecting the verse at whichever
   * end we arrive from. The chapter loads asynchronously, so the edge is
   * recorded and acted on once the verses land.
   */
  function stepChapter(direction: 1 | -1) {
    const bookIndex = bookOptions.findIndex((b) => b.name === selectedBook);
    if (bookIndex === -1) return;

    if (direction > 0) {
      pendingEdgeRef.current = 'first';
      if (chapter < (bookOptions[bookIndex].chapters || 1)) {
        setChapter(chapter + 1);
      } else {
        // Past the last chapter: on into the next book, wrapping at Revelation.
        const nextBook = bookOptions[(bookIndex + 1) % bookOptions.length];
        setSelectedBook(nextBook.name);
        setChapter(1);
      }
      return;
    }

    pendingEdgeRef.current = 'last';
    if (chapter > 1) {
      setChapter(chapter - 1);
    } else {
      const prevBook = bookOptions[(bookIndex - 1 + bookOptions.length) % bookOptions.length];
      setSelectedBook(prevBook.name);
      setChapter(prevBook.chapters || 1);
    }
  }

  async function sendAdjacentVerse(direction: 1 | -1) {
    if (!visibleVerses.length) return;
    const currentIndex = visibleVerses.findIndex((verse) => verse.reference === activeReference);

    if (currentIndex === -1) {
      // Nothing of this list is showing — enter from the end we came at.
      const verse = visibleVerses[direction > 0 ? 0 : visibleVerses.length - 1];
      if (verse) await sendVerse(verse, { direct: true });
      return;
    }

    const nextIndex = currentIndex + direction;
    if (nextIndex >= 0 && nextIndex < visibleVerses.length) {
      await sendVerse(visibleVerses[nextIndex], { direct: true });
      return;
    }

    /* Past an edge. Clamping used to re-send the verse already live, which
       sendVerse reads as "clicked what is showing" and clears the output — so
       the end of a chapter went blank and the next press jumped to the start. */
    if (results.length) {
      // A search result list has no neighbouring chapter, so wrap within it.
      const wrapped = (nextIndex + visibleVerses.length) % visibleVerses.length;
      await sendVerse(visibleVerses[wrapped], { direct: true });
      return;
    }
    stepChapter(direction);
  }

  function pinCurrent() {
    const verse = (highlightedVerse ? chapterVerses.find((v) => v.verse === highlightedVerse) : null) || results[0] || chapterVerses[0];
    if (!verse) return;
    setPinned((items) => [verse, ...items.filter((item) => item.reference !== verse.reference)].slice(0, 8));
  }

  /** Replaces the typed reference and puts the caret where typing resumes. */
  function setQueryWithCaret(next: string, caret: number) {
    pendingCaretRef.current = { value: next, caret };
    setQuery(next);
    searchInputRef.current?.focus();
  }

  /** Takes a book from the picker: names it, caret ready for the chapter. */
  function acceptBookPick(book: string) {
    setQueryWithCaret(`${book} `, book.length + 1);
    setBookPickDismissed(null);
  }

  /** Space and Tab alike accept the book being typed. True when it did. */
  function acceptBookCompletion(event: React.KeyboardEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const cursorPos = input.selectionStart ?? query.length;
    const typed = query.slice(0, cursorPos);
    const book = completeBookName(typed, bookOptions);
    if (!book || foldBookKey(book) === foldBookKey(typed)) return false;
    /* Everything before the caret is the book — "1 The" is one token to a
       reader and two to a regex — so the completion replaces all of it. */
    event.preventDefault();
    setQueryWithCaret(`${book} ${query.slice(cursorPos)}`, book.length + 1);
    return true;
  }

  function handleSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    /* A picker is open: arrows walk it, Enter or Tab takes the highlighted
       book, Escape puts it away until the next keystroke. */
    if (showBookChoices) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setBookPick((index) => (index + step + bookChoices.length) % bookChoices.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setBookPickDismissed(query);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        acceptBookPick(bookChoices[bookPick] || bookChoices[0]);
        return;
      }
    }

    const isSpaceKey = event.key === ' ' || event.key === 'Space' || event.code === 'Space';
    if (isSpaceKey) {
      const input = event.currentTarget;
      const cursorPos = input.selectionStart ?? query.length;
      const textBeforeCursor = query.slice(0, cursorPos);
      const textAfterCursor = query.slice(cursorPos);
      const match = textBeforeCursor.match(/^([\p{L}1-3 ]+)\s+(\d+)$/u) ||
        textBeforeCursor.match(/^([\p{L}1-3 ]+?)(\d+)$/u);
      if (match && (!textAfterCursor || /^\s*$/.test(textAfterCursor)) && bookCandidateMatches(match[1], bookOptions)) {
        event.preventDefault();
        let displayBook = String(match[1] || '').trim().replace(/\s+/g, ' ');
        displayBook = displayBook.replace(/^([1-3])(?=\p{L})/u, '$1 ');
        setQueryWithCaret(`${displayBook} ${match[2]}:${textAfterCursor}`, `${displayBook} ${match[2]}:`.length);
        return;
      }

      /* Still typing the book: the space finishes it. "Ecc" becomes
         "Ecclesiastes" and the operator goes straight on to the chapter. */
      if (acceptBookCompletion(event)) return;
    }

    /* Tab accepts the completion without typing the separating space. */
    if (event.key === 'Tab') acceptBookCompletion(event);

    if (event.key === 'Enter') {
      event.preventDefault();
      void (async () => {
        /* A book on its own is a place, not a keyword: "Ecc" + Enter reads
           Ecclesiastes 1 instead of searching the text for "ecc". */
        const typedBook = completeBookName(query.trim(), bookOptions);
        const effectiveQuery = typedBook ? `${typedBook} 1` : query;
        if (effectiveQuery !== query) setQuery(effectiveQuery);
        const ref = (await parseViaService(effectiveQuery, selectedVersion))?.reference || null;
        /* A reference sends from the service's own text, so the chapter on
           screen can never answer for a different one. A passage that spans
           verses or chapters is one scene; anything shorter is the verse it
           names. */
        if (ref) {
          const verses = await passageVerses(ref);
          if (verses.length > 0) {
            if (referenceBounds(ref).spans) void sendVerses(verses, { direct: true });
            else void sendVerse(verses[0], { direct: true });
            return;
          }
        }
        const found = await runSearch(effectiveQuery);
        const verseToSend = found[0] || results[0];
        if (verseToSend) void sendVerse(verseToSend, { direct: true });
      })();
    }
  }

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (!isFocusedDock(containerRef.current)) return;
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName?.toLowerCase();
      if (tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target?.isContentEditable) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        void sendAdjacentVerse(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        void sendAdjacentVerse(-1);
      }
    }
    const handleStepNext = () => {
      if (useAppStore.getState().isSlideEditorOpen) return;
      const activeScene = useAppStore.getState().display.currentScene;
      const isFocused = isFocusedDock(containerRef.current);
      if (isFocused || activeScene?.type === 'bible' || activeScene?.id?.startsWith('bible-')) {
        void sendAdjacentVerse(1);
      }
    };

    const handleStepPrev = () => {
      if (useAppStore.getState().isSlideEditorOpen) return;
      const activeScene = useAppStore.getState().display.currentScene;
      const isFocused = isFocusedDock(containerRef.current);
      if (isFocused || activeScene?.type === 'bible' || activeScene?.id?.startsWith('bible-')) {
        void sendAdjacentVerse(-1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('bsp:step-next', handleStepNext);
    window.addEventListener('bsp:step-prev', handleStepPrev);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('bsp:step-next', handleStepNext);
      window.removeEventListener('bsp:step-prev', handleStepPrev);
    };
  }, [visibleVerses, currentScene, previewScene, dualVersion, secondaryVersion, selectedVersion, versions, outputMode, operatingMode]);

  const chapterLabel = results.length
    ? `Search results · ${results.length}`
    : selectedBook
    ? `${selectedBook} ${chapter}`
    : 'Bible';

  /**
   * Top bar: Books matrix navigator, Strong's concordance toggle, Single/Dual switch, Move arrow
   */
  const navToolbar = (
    <div className="blk blk--bar" key="bible-nav-toolbar">
      <div style={styles.controlsRow}>
        {/* 1. Matrix Grid Navigator Toggle Button (Books) */}
        <button
          onClick={() => setShowGridPicker((v) => !v)}
          style={{
            height: 38,
            padding: '0 12px',
            background: showGridPicker ? 'rgba(56, 189, 248, 0.15)' : 'var(--chrome-control)',
            border: showGridPicker ? '1px solid #38bdf8' : '1px solid var(--border-primary)',
            borderRadius: 6,
            color: showGridPicker ? '#38bdf8' : 'var(--text-secondary)',
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            transition: 'all 0.15s ease',
            flexShrink: 0,
          }}
          title={t('bible.gridPicker')}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="14" width="7" height="7" rx="1.5" />
            <rect x="3" y="14" width="7" height="7" rx="1.5" />
          </svg>
          <span>{t('bible.books')}</span>
        </button>

        {/* 2. Strong's Lexicon Toggle Button (Icon-Only 'S') */}
        <button
          type="button"
          onClick={() => {
            setShowStrongs((prev) => {
              const next = !prev;
              if (!next) {
                if (currentScene?.content?.wordStudy || currentScene?.id?.startsWith('wordstudy-')) {
                  setCurrentScene(null);
                }
                if (previewScene?.content?.wordStudy || previewScene?.id?.startsWith('wordstudy-')) {
                  setPreviewScene(null);
                }
                setPinnedStrongs(null);
                setHoveredStrongs(null);
              }
              return next;
            });
          }}
          style={{
            height: 38,
            width: 38,
            padding: 0,
            background: showStrongs ? 'rgba(255, 85, 0, 0.15)' : 'var(--chrome-control)',
            border: showStrongs ? '1px solid rgba(255, 85, 0, 0.4)' : '1px solid var(--border-primary)',
            borderRadius: 6,
            color: showStrongs ? '#FF5500' : 'var(--text-secondary)',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'all 0.15s ease',
            flexShrink: 0,
          }}
          title={showStrongs ? "Strong's Concordance Active (Click to hide)" : "Toggle Strong's Concordance / Lexicon (S)"}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" strokeWidth="1.8" />
            <path d="M15.5 8.5c-.7-1-1.8-1.5-3.2-1.5-2.2 0-3.3 1.2-3.3 2.8 0 3.3 6.5 2.2 6.5 5.7 0 1.8-1.4 3-3.5 3-1.6 0-2.8-.7-3.6-1.8" strokeWidth="2.4" />
          </svg>
        </button>

        {/* Hover Lookup Toggle Button (Icon-Only) */}
        {showStrongs && (
          <button
            type="button"
            onClick={() => setEnableHoverLookup((v) => !v)}
            style={{
              height: 38,
              width: 38,
              padding: 0,
              background: enableHoverLookup ? 'rgba(255, 85, 0, 0.15)' : 'var(--chrome-control)',
              border: enableHoverLookup ? '1px solid rgba(255, 85, 0, 0.4)' : '1px solid var(--border-primary)',
              borderRadius: 6,
              color: enableHoverLookup ? '#FF5500' : 'var(--text-secondary)',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'all 0.15s ease',
              flexShrink: 0,
            }}
            title={enableHoverLookup ? "Hover Lexicon Lookup Active (Click to disable)" : "Enable Hover Lexicon Lookup (Hover over Strong's numbers to view definition)"}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
        )}

        {/* 3. Single / Dual Version Toggle Button */}
        <button
          type="button"
          onClick={() => handleDualVersionToggle(!dualVersion)}
          style={{
            height: 38,
            width: 38,
            padding: 0,
            background: dualVersion ? 'rgba(255, 85, 0, 0.15)' : 'var(--chrome-control)',
            border: dualVersion ? '1px solid rgba(255, 85, 0, 0.4)' : '1px solid var(--border-primary)',
            borderRadius: 6,
            color: dualVersion ? '#FF5500' : 'var(--text-secondary)',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'all 0.15s ease',
            flexShrink: 0,
          }}
          title={dualVersion ? `${t('bible.dualVersion')} (Click to switch to Single)` : `${t('bible.singleVersion')} (Click to enable Dual Version)`}
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="8" height="18" rx="1.5" />
            <rect x="13" y="3" width="8" height="18" rx="1.5" />
          </svg>
        </button>

        {secondaryNotice && (
          <span
            style={{ fontSize: 11, color: 'var(--text-dim)', padding: '0 2px' }}
            data-secondary-notice
            title={secondaryNotice}
          >
            {secondaryNotice || SECONDARY_MISSING_NOTICE}
          </span>
        )}

        {dualVersion && (
          <button
            type="button"
            onClick={() => handleDualLayoutToggle(dualLayout === 'vertical' ? 'horizontal' : 'vertical')}
            style={{
              height: 38,
              width: 38,
              padding: 0,
              background: 'var(--chrome-control)',
              border: '1px solid var(--border-primary)',
              borderRadius: 6,
              color: 'var(--text-secondary)',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'all 0.15s ease',
              flexShrink: 0,
            }}
            title={dualLayout === 'horizontal' ? 'Dual Layout: Side-by-Side (Click to switch to Stacked)' : 'Dual Layout: Stacked (Click to switch to Side-by-Side)'}
          >
            {dualLayout === 'horizontal' ? (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="8" height="16" rx="1.5" />
                <rect x="13" y="4" width="8" height="16" rx="1.5" />
              </svg>
            ) : (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="4" y="3" width="16" height="8" rx="1.5" />
                <rect x="4" y="13" width="16" height="8" rx="1.5" />
              </svg>
            )}
          </button>
        )}

        {/* 4. Single Background Dropdown Popover Button */}
        <div style={{ position: 'relative', display: 'inline-flex' }}>
          <button
            ref={bgPickerRef}
            type="button"
            onClick={() => setShowBgPicker((v) => !v)}
            style={{
              height: 38,
              width: 38,
              padding: 0,
              background: showBgPicker ? 'rgba(56, 189, 248, 0.15)' : 'var(--chrome-control)',
              border: showBgPicker ? '1px solid #38bdf8' : '1px solid var(--border-primary)',
              borderRadius: 6,
              color: showBgPicker ? '#38bdf8' : 'var(--text-secondary)',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'all 0.15s ease',
              flexShrink: 0,
            }}
            title="Choose background for Bible displays (Theme, Image, Video, Color, Gradient)"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <circle cx="8.5" cy="8.5" r="1.5" />
              <polyline points="21 15 16 10 5 21" />
            </svg>
          </button>

          <BackgroundPopover
            isOpen={showBgPicker}
            onClose={() => setShowBgPicker(false)}
            anchorRef={bgPickerRef}
            value={currentBibleEffectiveBackground}
            onChange={(bg) => bg && setThemeBackground(bg, bibleOutputMode)}
            workspaceLabel="Bible"
            outputMode={bibleOutputMode === 'lowerThird' ? 'LT' : 'FS'}
            isLinked={isThemeFsLtLinked}
          />
        </div>

        {/* 5. Themes Button to open Theme Studio (Icon Only) */}
        <button
          type="button"
          onClick={() =>
            openThemeStudio({
              contentMode: 'bible',
              surfaceTab: bibleOutputMode === 'lowerThird' ? 'lt' : 'full',
            })
          }
          style={{
            height: 38,
            width: 38,
            padding: 0,
            background: 'var(--chrome-control)',
            border: '1px solid var(--border-primary)',
            borderRadius: 6,
            color: 'var(--text-secondary)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'all 0.15s ease',
            flexShrink: 0,
          }}
          title="Theme Studio"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
            <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
            <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
            <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
            <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
          </svg>
        </button>

        {/* 6. FX Animation Popover Button */}
        <button
          ref={fxButtonRef}
          type="button"
          onClick={() => setIsFxPopoverOpen((v) => !v)}
          style={{
            height: 38,
            width: 38,
            padding: 0,
            background: isFxPopoverOpen ? 'rgba(255, 85, 0, 0.15)' : 'var(--chrome-control)',
            border: isFxPopoverOpen ? '1px solid #FF5500' : '1px solid var(--border-primary)',
            borderRadius: 6,
            color: isFxPopoverOpen ? '#FF5500' : 'var(--text-secondary)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'all 0.15s ease',
            flexShrink: 0,
          }}
          title="Animation FX"
        >
          <span style={{ fontFamily: "'Georgia', serif", fontStyle: 'italic', fontSize: 16, fontWeight: 900, lineHeight: 1 }}>
            fx
          </span>
        </button>

        <FxAnimationPopover
          isOpen={isFxPopoverOpen}
          onClose={() => setIsFxPopoverOpen(false)}
          anchorRef={fxButtonRef}
          workspaceLabel="Bible"
        />

        {/* 7. Fast-Version Switcher Pills — five slots the operator fills */}
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginLeft: 4 }}>
          {pinnedVersions.map((v) => {
            const isActive = selectedVersion === v.id;
            return (
              <button
                key={v.id}
                type="button"
                className="bible-fast-version-pill"
                data-version-id={v.id}
                data-active={isActive || undefined}
                onClick={() => handleVersionChange(v.id)}
                title={`Switch to ${v.name} (${v.abbreviation})`}
              >
                {v.abbreviation}
              </button>
            );
          })}
          <button
            ref={pinButtonRef}
            type="button"
            className="bible-fast-version-pill bible-fast-version-pill--edit"
            data-active={isPinEditorOpen || undefined}
            onClick={() => setIsPinEditorOpen((open) => !open)}
            title="Choose and order the translations shown here"
            aria-label="Choose fast versions"
            aria-haspopup="dialog"
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 17v5" />
              <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
            </svg>
          </button>
        </div>

        <VersionPinsPopover
          isOpen={isPinEditorOpen}
          onClose={() => setIsPinEditorOpen(false)}
          anchorRef={pinButtonRef}
          versions={versionOptions}
          pinned={pinnedVersions}
          onPin={pinVersion}
          onUnpin={unpinVersion}
          onMove={movePin}
        />

        <div style={{ flex: 1 }} />

        {/* 4. Move top navigation bar arrow */}
        <MoveBarButton
          position={topBarPosition}
          onMove={moveTopBar}
          label="Bible navigation bar"
          style={styles.iconNavBtn}
        />
      </div>
    </div>
  );

  /**
   * Bottom bar: Bible version dropdowns, Search box, Prev/Next verse, FS/LT mode, Move arrow
   */
  const searchToolbar = (
    <div className="blk blk--bar" key="bible-search-toolbar">
      <div style={styles.controlsRow}>
        {/* 1. Custom dark translation dropdown */}
        <CustomDropdown
          value={selectedVersion}
          options={versionOptions.map((v) => ({ value: v.id, label: v.abbreviation, sublabel: v.name }))}
          onChange={(val) => handleVersionChange(val)}
          title={t('bible.selectTranslation')}
          buttonStyle={{ height: 38 }}
        />

        {/* Secondary Version Selector when Dual Version is active */}
        {dualVersion && (
          <CustomDropdown
            value={secondaryVersion}
            options={versionOptions.map((v) => ({ value: v.id, label: `+ ${v.abbreviation}`, sublabel: v.name }))}
            onChange={(val) => handleSecondaryVersionChange(val)}
            title="Secondary Parallel Translation"
            buttonStyle={{ height: 38 }}
          />
        )}

        {/* 2. Unified Search Input (reference or keyword) */}
        <div style={styles.searchField}>
          <input
            ref={searchInputRef}
            data-bible-search
            style={styles.searchInput}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onBlur={() => {
              const typed = query;
              void (async () => {
                const normalized = (await parseViaService(typed, selectedVersion))?.normalized || '';
                /* Only canonize what the operator left in the box, never what
                   they typed after it. */
                if (normalized) setQuery((current) => (current === typed ? normalized : current));
              })();
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder={t('bible.searchPlaceholder')}
          />
          {bookGhost && (
            <div style={styles.searchGhost} aria-hidden data-bible-book-ghost>
              <span style={{ visibility: 'hidden' }}>{query}</span>
              <span>{bookGhost}</span>
            </div>
          )}
          {showBookChoices && bookPickRect && createPortal(
            <div
              role="listbox"
              aria-label="Matching books"
              data-bible-book-picker
              style={{ ...styles.bookPickList, left: bookPickRect.left, bottom: bookPickRect.bottom, width: bookPickRect.width }}
            >
              {bookChoices.map((book, index) => (
                <button
                  key={book}
                  type="button"
                  role="option"
                  aria-selected={index === bookPick}
                  data-bible-book={book}
                  /* Keeps the caret in the box, so the next typed digit still
                     lands in the reference. */
                  onMouseDown={(e) => e.preventDefault()}
                  /* Movement, not arrival: a list that opens under a parked
                     pointer must not steal the highlight from the keyboard. */
                  onMouseMove={() => setBookPick(index)}
                  onClick={() => acceptBookPick(book)}
                  style={{ ...styles.bookPickRow, ...(index === bookPick ? styles.bookPickRowActive : {}) }}
                >
                  <span>{book}</span>
                  <span style={styles.bookPickMeta}>
                    {bookOptions.find((b) => b.name === book)?.chapters || 1}
                  </span>
                </button>
              ))}
            </div>,
            document.body,
          )}
        </div>

        {/* 3. Previous and next verse navigation */}
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <button
            style={{
              ...styles.iconNavBtn,
              opacity: !visibleVerses.length ? 0.4 : 1,
              cursor: !visibleVerses.length ? 'not-allowed' : 'pointer',
            }}
            disabled={!visibleVerses.length}
            onClick={() => sendAdjacentVerse(-1)}
            title={t('bible.prevVerse')}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <button
            style={{
              ...styles.iconNavBtn,
              opacity: !visibleVerses.length ? 0.4 : 1,
              cursor: !visibleVerses.length ? 'not-allowed' : 'pointer',
            }}
            disabled={!visibleVerses.length}
            onClick={() => sendAdjacentVerse(1)}
            title={t('bible.nextVerse')}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>

        {/* 4. Independent Bible Fullscreen / Lower Third Output Mode Switch with Link Toggle */}
        <div style={{ display: 'inline-flex', alignItems: 'center', height: 38, background: 'var(--chrome-control, #161414)', border: '1px solid var(--border-primary, rgba(255,255,255,0.08))', borderRadius: 6, padding: 3, gap: 3, boxSizing: 'border-box' }}>
          <button
            type="button"
            onClick={() => setBibleOutputMode('fullscreen')}
            style={{
              height: 30,
              padding: '0 10px',
              fontSize: 11,
              fontWeight: 700,
              border: 'none',
              borderRadius: 4,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: bibleOutputMode === 'fullscreen' ? 'var(--accent, #FF5500)' : 'transparent',
              color: bibleOutputMode === 'fullscreen' ? '#ffffff' : 'var(--text-secondary)',
              transition: 'all 0.15s ease',
            }}
            title="Bible Fullscreen Output Mode (FS)"
          >
            FS
          </button>

          {/* Link button between FS and LT */}
          <button
            type="button"
            onClick={() => toggleThemeFsLtLinked(bibleOutputMode === 'lowerThird' ? 'lowerThird' : 'fullscreen')}
            style={{
              width: 26,
              height: 30,
              padding: 0,
              border: 'none',
              borderRadius: 3,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: isThemeFsLtLinked ? 'rgba(255, 85, 0, 0.18)' : 'transparent',
              color: isThemeFsLtLinked ? 'var(--accent, #FF5500)' : 'var(--text-dim)',
              transition: 'all 0.15s ease',
            }}
            title={isThemeFsLtLinked ? 'Linked: Background changes affect both Fullscreen and Lower Third (click to unlink)' : 'Unlinked: Background changes apply independently to active mode (click to link)'}
          >
            {isThemeFsLtLinked ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
              </svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                <line x1="2" y1="2" x2="22" y2="22" stroke="var(--tally-fault, #ef4444)" strokeWidth="2" />
              </svg>
            )}
          </button>

          <button
            type="button"
            onClick={() => setBibleOutputMode('lowerThird')}
            style={{
              height: 30,
              padding: '0 10px',
              fontSize: 11,
              fontWeight: 700,
              border: 'none',
              borderRadius: 4,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: bibleOutputMode === 'lowerThird' ? 'var(--accent, #FF5500)' : 'transparent',
              color: bibleOutputMode === 'lowerThird' ? '#ffffff' : 'var(--text-secondary)',
              transition: 'all 0.15s ease',
            }}
            title="Bible Lower Third Output Mode (LT)"
          >
            LT
          </button>
        </div>

        {/* 5. Move bottom search & output bar arrow */}
        <MoveBarButton
          position={bottomBarPosition}
          onMove={moveBottomBar}
          label="Bible search toolbar"
          style={styles.iconNavBtn}
        />
      </div>
    </div>
  );

  return (
    <div ref={containerRef} className="blk-col" style={styles.panel}>
      {topBarPosition === 'top' && navToolbar}
      {bottomBarPosition === 'top' && searchToolbar}

      <Block
        className="blk-fill"
        title={chapterLabel}
        tools={(
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <BlockButton
              onClick={() => setShowGridPicker((v) => !v)}
              active={showGridPicker}
              title={t('bible.gridPicker')}
            >
              {showGridPicker ? t('panel.close') : t('bible.books')}
            </BlockButton>
            <BlockButton onClick={() => { void handlePickImport(); }} disabled={importing} title={t('bible.importTitle')}>
              {importing ? t('panel.importing') : t('panel.import')}
            </BlockButton>
            <BlockButton onClick={() => setShowManageTranslations(true)} title="Manage and remove Bible translations">
              Manage
            </BlockButton>
            <span style={{ ...type.caption, color: 'var(--text-dim)', lineHeight: 1 }}>
              {currentVersion?.name || selectedVersion}
            </span>
          </div>
        )}
      >
        {pinned.length > 0 && (
          <div style={styles.chips}>
            {pinned.map((verse) => (
              <button
                key={verse.reference}
                className="btn btn-sm btn-secondary"
                onClick={() => {
                  navigateToVerse(verse);
                  void sendVerse(verse);
                }}
                onDoubleClick={() => {
                  navigateToVerse(verse);
                  void sendVerse(verse, { direct: true });
                }}
              >
                {verse.reference}
              </button>
            ))}
          </div>
        )}

        {showGridPicker ? (
          <BibleGridPicker
            books={bookOptions}
            selectedVersion={selectedVersion}
            currentBook={selectedBook}
            currentChapter={chapter}
            onSelectPassage={async (passage: { book: string; chapter: number; verse: number }) => {
              setSelectedBook(passage.book);
              setChapter(passage.chapter);
              setHighlightedVerse(passage.verse);
              setSelectedVerseNumbers([passage.verse]);
              setResults([]);
              setQuery('');
              setShowGridPicker(false);

              // Immediately fetch chapter verses and dispatch to display / preview
              const verses = await window.BSP?.bible?.getChapter({
                versionId: selectedVersion,
                book: passage.book,
                chapter: passage.chapter,
              }).catch(() => []);

              if (verses && verses.length > 0) {
                setChapterVerses(verses);
                const targetVerse = verses.find((v) => v.verse === passage.verse) || verses[0];
                if (targetVerse) {
                  // In Basic Mode: goes live to display immediately ({ direct: true })
                  // In Studio Mode: goes to preview first ({ direct: false })
                  void sendVerse(targetVerse, { direct: operatingMode === 'basic' });
                }
              }
            }}
            onClose={() => setShowGridPicker(false)}
          />
        ) : mode === 'text' ? (
          <textarea
            className="input"
            value={chapterVerses.map((v) => `${v.verse}. ${v.text}`).join('\n\n')}
            readOnly
            style={styles.textMode}
          />
        ) : (
          <div style={styles.grid}>
            {lexiconResult && (
              <WordStudyCard entry={lexiconResult} onClose={() => setLexiconResult(null)} />
            )}
            {results.length > 0 && (
              <div style={styles.resultsHeading}>{t('bible.searchResults')}</div>
            )}
            {(results.length ? results : chapterVerses).map((verse, index) => {
              const isHighlighted = !results.length && highlightedVerse === verse.verse;
              const isLive = currentScene?.type === 'bible' && currentScene.name === verse.reference;
              const isPreview = previewScene?.type === 'bible' && previewScene.name === verse.reference;
              const isSelectedMulti = selectedVerseNumbers.length > 1 && selectedVerseNumbers.includes(verse.verse);

              const borderStyle = isLive
                ? '2px solid #FF5500'
                : isPreview
                ? '1px solid var(--tally-preview)'
                : isSelectedMulti
                ? '1px solid #FF5500'
                : isHighlighted
                ? '1px solid var(--chrome-control-active)'
                : '1px solid var(--border-primary)';

              const backgroundStyle = isLive
                ? 'var(--accent-dim)'
                : isPreview
                ? 'rgba(59, 130, 246, 0.08)'
                : isSelectedMulti
                ? 'var(--accent-glow)'
                : isHighlighted
                ? 'var(--chrome-control-active)'
                : 'var(--bg-surface)';

              return (
                <div
                  key={`${verse.reference}-${verse.version}`}
                  className="row-hover"
                  /* Which verse this row is, and whether the panel is sitting on
                     it, stated in the DOM rather than only in the border's
                     colour — a dock sync and a click both have to be able to
                     ask the panel where it landed. */
                  data-verse={verse.verse}
                  data-highlighted={isHighlighted ? 'true' : 'false'}
                  ref={(el) => { verseRefs.current[verse.reference] = el; }}
                  onClick={(e) => handleRowClick(verse, index, e, false)}
                  onDoubleClick={(e) => handleRowClick(verse, index, e, true)}
                  draggable={true}
                  onDragStart={(e) => {
                    const sceneId = bibleSceneId(verse);
                    const scene: Scene = {
                      id: sceneId,
                      name: verse.reference,
                      type: 'bible',
                      content: {
                        text: verse.text,
                        reference: `${verse.reference} (${versionLabelFor(verse.version || selectedVersion, versions)})`,
                        version: verse.version || selectedVersion,
                      },
                      transition: {
                        type: fxSettings.transitionType,
                        duration: fxSettings.duration,
                        easing: 'ease',
                        animateBackground: fxSettings.animateBackground,
                      },
                      animateBackground: fxSettings.animateBackground,
                    };
                    const queuePayload = {
                      reference: verse.reference,
                      text: verse.text,
                      type: 'bible',
                      source: 'Manual',
                      scene,
                    };
                    e.dataTransfer.setData('application/bsp-queue-item', JSON.stringify(queuePayload));
                    e.dataTransfer.setData('text/plain', `${verse.reference}: ${verse.text}`);
                    e.dataTransfer.effectAllowed = 'copyMove';
                  }}
                  style={{
                    height: showStrongs ? 'auto' : 38,
                    minHeight: 38,
                    padding: showStrongs ? '8px 12px' : '0 12px',
                    background: backgroundStyle,
                    border: borderStyle,
                    borderRadius: 6,
                    display: 'flex',
                    alignItems: showStrongs ? 'flex-start' : 'center',
                    gap: 10,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                    userSelect: 'none',
                    boxSizing: 'border-box',
                  }}
                  title={operatingMode === 'studio'
                    ? 'Click to stage in Preview · double-click to go straight to Program'
                    : 'Click to go live'}
                >
                  {/* Confidence when searching, plain verse number when browsing */}
                  {results.length > 0 ? (
                    <span style={{ ...styles.confidence, marginTop: showStrongs ? 2 : 0 }}>
                      <span style={styles.confidenceDot} />
                      {confidenceFor(verse, index)}%
                    </span>
                  ) : (
                    <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-dim)', minWidth: 22, flexShrink: 0, marginTop: showStrongs ? 2 : 0 }}>
                      {verse.verse}
                    </span>
                  )}

                  {/* Reference and translation chip when displaying search results */}
                  {results.length > 0 && (
                    <>
                      <span style={{ ...styles.resultRef, marginTop: showStrongs ? 2 : 0 }}>{verse.reference.toUpperCase()}</span>
                      <span style={{ ...styles.versionChip, marginTop: showStrongs ? 2 : 0 }}>{verse.version || selectedVersion}</span>
                    </>
                  )}

                  {/* Inline Status Badges */}
                  {isLive && <span style={{ ...styles.liveBadge, marginTop: showStrongs ? 2 : 0 }}>LIVE</span>}
                  {isPreview && !isLive && <span style={{ ...styles.previewBadge, marginTop: showStrongs ? 2 : 0 }}>PREVIEW</span>}

                  {/* Verse body text — single line when normal, multi-line when Strong is enabled */}
                  <span
                    style={{
                      flex: 1,
                      fontSize: 13,
                      color: 'var(--text-primary)',
                      whiteSpace: showStrongs ? 'normal' : 'nowrap',
                      overflow: showStrongs ? 'visible' : 'hidden',
                      textOverflow: showStrongs ? 'clip' : 'ellipsis',
                      lineHeight: showStrongs ? '1.5' : '38px',
                    }}
                    title={verse.text}
                  >
                    {showStrongs ? (
                      <AnnotatedVerseText
                        text={verse.text}
                        book={verse.book}
                        showStrongs={showStrongs}
                        enableHoverLookup={enableHoverLookup}
                        isPinned={!!pinnedStrongs}
                        activeStrongs={currentScene?.content?.wordStudy?.strongs || previewScene?.content?.wordStudy?.strongs}
                        onHoverStrongs={(entry, e) => {
                          if (pinnedStrongs || !enableHoverLookup) return;
                          if (entry && e) {
                            setHoveredStrongs({ entry, x: e.clientX, y: e.clientY, verse });
                          } else {
                            setHoveredStrongs(null);
                          }
                        }}
                        onContextMenuStrongs={(entry, e) => {
                          setPinnedStrongs({ entry, x: e.clientX, y: e.clientY, verse });
                          setHoveredStrongs(null);
                        }}
                        onClickStrongs={(entry, e) => {
                          e.stopPropagation();
                          const isDoubleClick = e.detail === 2;
                          const goesLive = isDoubleClick || operatingMode === 'basic';
                          const activeScene = goesLive ? currentScene : previewScene;
                          const isAlreadyActive =
                            activeScene?.content?.wordStudy?.strongs === entry.strongs ||
                            activeScene?.id === `wordstudy-${entry.strongs}`;

                          if (isAlreadyActive) {
                            void sendVerse(verse, { direct: isDoubleClick, forceUpdate: true });
                            setPinnedStrongs(null);
                            setHoveredStrongs(null);
                            return;
                          }

                          const scene: Scene = {
                            id: `wordstudy-${entry.strongs}`,
                            name: `Word Study: ${entry.transliteration}`,
                            type: 'bible',
                            background: undefined,
                            content: {
                              text: `${entry.lemma} (${entry.transliteration} • ${entry.strongs}) — ${entry.gloss}: ${entry.definition}`,
                              reference: `Word Study: ${entry.transliteration} (${entry.strongs})`,
                              wordStudy: entry,
                            },
                            transition: { type: 'fade', duration: 0.15 },
                          };
                          projectScene(scene, { direct: isDoubleClick });
                          window.BSP?.display?.sendState?.({
                            mode: 'lowerThird',
                            outputMode: 'lowerThird',
                            lowerThirdText: `${entry.lemma} (${entry.transliteration} • ${entry.strongs})`,
                            lowerThirdSub: `${entry.gloss}: ${entry.definition}`,
                          });
                        }}
                      />
                    ) : (
                      highlightTerm(verse.text, searchTerm)
                    )}
                  </span>

                  {/* Queue Plus (+) Button — revealed on row hover */}
                  <button
                    type="button"
                    className="row-action"
                    onClick={(e) => {
                      e.stopPropagation();
                      const sceneId = bibleSceneId(verse);
                      const scene: Scene = {
                        id: sceneId,
                        name: verse.reference,
                        type: 'bible',
                        content: {
                          text: verse.text,
                          reference: `${verse.reference} (${versionLabelFor(verse.version || selectedVersion, versions)})`,
                          version: verse.version || selectedVersion,
                        },
                        transition: {
                          type: fxSettings.transitionType,
                          duration: fxSettings.duration,
                          easing: 'ease',
                          animateBackground: fxSettings.animateBackground,
                        },
                        animateBackground: fxSettings.animateBackground,
                      };
                      addToQueue({
                        reference: verse.reference,
                        text: verse.text,
                        type: 'bible',
                        source: 'Manual',
                        scene,
                      });
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--text-secondary)',
                      fontSize: 16,
                      fontWeight: 400,
                      cursor: 'pointer',
                      padding: '2px 6px',
                      borderRadius: 4,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                    title={t('bible.addToQueue')}
                  >
                    +
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div style={styles.footerNote}>
          {t('bible.footerNote')}
        </div>
      </Block>

      {topBarPosition === 'bottom' && navToolbar}
      {bottomBarPosition === 'bottom' && searchToolbar}

      {(pinnedStrongs || hoveredStrongs) && (() => {
        const activePopover = pinnedStrongs || hoveredStrongs!;
        const isPinned = !!pinnedStrongs;
        return (
          <div
            ref={strongsPopoverRef}
            style={{
              position: 'fixed',
              left: strongsPopoverPos ? strongsPopoverPos.left : Math.min(activePopover.x + 12, window.innerWidth - 372),
              top: strongsPopoverPos ? strongsPopoverPos.top : activePopover.y + 12,
              visibility: strongsPopoverPos ? 'visible' : 'hidden',
              zIndex: 9999,
              width: 360,
              maxHeight: strongsPopoverPos ? strongsPopoverPos.maxHeight : Math.min(600, window.innerHeight - 24),
              overflowY: 'auto',
              pointerEvents: isPinned ? 'auto' : 'none',
              background: 'var(--bsp-surface, rgba(20, 20, 26, 0.98))',
              border: isPinned ? '1px solid var(--accent, #FF5500)' : '1px solid var(--border-primary, rgba(255, 255, 255, 0.15))',
              borderRadius: 14,
              boxShadow: 'var(--shadow-lg, 0 20px 60px rgba(0, 0, 0, 0.85))',
              backdropFilter: 'blur(20px)',
            }}
          >
            {isPinned && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 14px',
                  background: 'rgba(255, 85, 0, 0.2)',
                  borderBottom: '1px solid rgba(255, 85, 0, 0.35)',
                  borderRadius: '13px 13px 0 0',
                  fontSize: 12,
                  fontWeight: 700,
                  color: '#FF5500',
                  userSelect: 'none',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M12 17v5" />
                    <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
                  </svg>
                  {t('bible.pinnedLookup')}
                </span>
                <button
                  onClick={() => {
                    setPinnedStrongs(null);
                    setHoveredStrongs(null);
                  }}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#FF5500',
                    fontWeight: 800,
                    fontSize: 14,
                    cursor: 'pointer',
                    padding: '0 4px',
                  }}
                  title={t('bible.unpinLookup')}
                >
                  ✕
                </button>
              </div>
            )}
            <WordStudyCard entry={activePopover.entry} sourceVerse={activePopover.verse} />
          </div>
        );
      })()}

      {/* Overwrite Confirmation Modal Dialog */}
      {pendingOverwrite && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0, 0, 0, 0.62)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 20,
          }}
          onClick={() => setPendingOverwrite(null)}
        >
          <div
            style={{
              background: 'var(--bsp-surface)',
              border: '1px solid var(--bsp-edge)',
              borderRadius: 'var(--bsp-r-modal, 16px)',
              padding: 24,
              maxWidth: 440,
              width: '100%',
              boxShadow: 'var(--bsp-e3)',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: '50%',
                  background: 'rgba(255, 85, 0, 0.15)',
                  border: '1px solid rgba(255, 85, 0, 0.4)',
                  color: '#FF5500',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                  <line x1="12" y1="9" x2="12" y2="13" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
              </div>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
                  Bible Translation Already Exists
                </h3>
                <p style={{ margin: '4px 0 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                  <strong>{pendingOverwrite.versionName} ({pendingOverwrite.versionId})</strong> is already installed in your library.
                </p>
              </div>
            </div>

            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>
              Would you like to overwrite the existing translation file with your newly imported version, or cancel?
            </p>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
              <button
                className="btn btn-secondary"
                onClick={() => setPendingOverwrite(null)}
                style={{ padding: '8px 16px', fontSize: 13, borderRadius: 6, cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                className="btn"
                onClick={() => { void handleConfirmOverwrite(); }}
                style={{
                  padding: '8px 16px',
                  fontSize: 13,
                  borderRadius: 6,
                  background: '#FF5500',
                  color: '#FFF',
                  fontWeight: 700,
                  border: 'none',
                  cursor: 'pointer',
                }}
              >
                Overwrite Translation
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manage Bible Translations Modal */}
      {showManageTranslations && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0, 0, 0, 0.62)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 20,
          }}
          onClick={closeManageTranslations}
        >
          <div
            data-manage-versions-modal
            style={{
              background: 'var(--bsp-surface)',
              border: '1px solid var(--bsp-edge)',
              borderRadius: 'var(--bsp-r-modal, 16px)',
              padding: 24,
              maxWidth: 520,
              width: '100%',
              maxHeight: '80vh',
              boxShadow: 'var(--bsp-e3)',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--border-primary)', paddingBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#FF5500" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                  <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                </svg>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
                  Manage Bible Translations
                </h3>
              </div>
              <button
                type="button"
                onClick={closeManageTranslations}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-dim)',
                  fontSize: 18,
                  cursor: 'pointer',
                  padding: 4,
                  lineHeight: 1,
                }}
              >
                ✕
              </button>
            </div>

            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
              Rename what a translation is called, and remove any custom Bibles you have imported into the app:
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto', maxHeight: 360, paddingRight: 4 }}>
              {versions.map((ver) => (
                <div
                  key={ver.id}
                  data-version-row={ver.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '10px 12px',
                    background: 'var(--chrome-control)',
                    border: '1px solid var(--border-primary)',
                    borderRadius: 8,
                    gap: 12,
                  }}
                >
                  {editingVersionId === ver.id ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          data-version-name-input
                          value={editVersionName}
                          onChange={(e) => setEditVersionName(e.target.value)}
                          placeholder="Display name"
                          maxLength={80}
                          autoFocus
                          style={styles.versionLabelInput}
                        />
                        <input
                          data-version-abbrev-input
                          value={editVersionAbbreviation}
                          onChange={(e) => setEditVersionAbbreviation(e.target.value)}
                          placeholder="Abbrev."
                          maxLength={24}
                          style={{ ...styles.versionLabelInput, flex: '0 0 92px', textTransform: 'uppercase' }}
                        />
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                        Saved scenes keep resolving through {ver.id}; only the name on screen changes.
                      </span>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-primary)' }}>
                          {ver.name}
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--text-dim)', background: 'var(--bg-elevated)', padding: '1px 6px', borderRadius: 4 }}>
                          {ver.id}
                        </span>
                        {ver.isRenamed && (
                          <span
                            title="Renamed by the operator. Saved scenes still resolve through this translation's own id."
                            style={{ fontSize: 10, color: '#FF5500', background: 'rgba(255, 85, 0, 0.15)', padding: '1px 6px', borderRadius: 4, fontWeight: 600 }}
                          >
                            Renamed
                          </span>
                        )}
                        {ver.isUser ? (
                          <span style={{ fontSize: 10, color: '#3b82f6', background: 'rgba(59, 130, 246, 0.15)', padding: '1px 6px', borderRadius: 4, fontWeight: 600 }}>
                            Imported
                          </span>
                        ) : ver.hasUserCopy ? (
                          <span
                            title="Your imported file shares this built-in translation's id, so the built-in text is the one in use."
                            style={{ fontSize: 10, color: '#d97706', background: 'rgba(217, 119, 6, 0.15)', padding: '1px 6px', borderRadius: 4, fontWeight: 600 }}
                          >
                            Imported copy hidden
                          </span>
                        ) : (
                          <span style={{ fontSize: 10, color: 'var(--text-dim)', background: 'var(--bg-elevated)', padding: '1px 6px', borderRadius: 4 }}>
                            Standard
                          </span>
                        )}
                      </div>
                      {ver.language && (
                        <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                          Language: {ver.language}
                        </span>
                      )}
                    </div>
                  )}

                  {editingVersionId === ver.id ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        data-version-save
                        onClick={() => void handleSaveVersionLabel(ver)}
                        disabled={savingVersionLabel}
                        style={{ ...styles.versionRowButton, color: '#FF5500', borderColor: 'rgba(255, 85, 0, 0.4)' }}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        data-version-reset
                        onClick={() => void handleSaveVersionLabel(ver, true)}
                        disabled={savingVersionLabel}
                        style={styles.versionRowButton}
                      >
                        Reset
                      </button>
                      <button
                        type="button"
                        data-version-cancel
                        onClick={() => setEditingVersionId(null)}
                        style={styles.versionRowButton}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      <button
                        type="button"
                        data-rename-version={ver.id}
                        onClick={() => beginEditVersion(ver)}
                        title="Rename what this translation is called on screen"
                        style={styles.versionRowButton}
                      >
                        Rename
                      </button>
                      {ver.isUser || ver.hasUserCopy ? (
                        <button
                          type="button"
                          onClick={() => {
                            const verb = ver.isUser ? 'delete' : "remove your imported copy of";
                            if (window.confirm(`Are you sure you want to ${verb} the translation "${ver.name}" (${ver.id})?`)) {
                              void handleDeleteVersion(ver.id);
                            }
                          }}
                          style={{
                            padding: '5px 12px',
                            fontSize: 12,
                            fontWeight: 600,
                            color: '#ff4d4f',
                            background: 'rgba(255, 77, 79, 0.1)',
                            border: '1px solid rgba(255, 77, 79, 0.3)',
                            borderRadius: 6,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                            transition: 'all 0.15s ease',
                          }}
                        >
                          {ver.isUser ? 'Delete' : 'Remove copy'}
                        </button>
                      ) : (
                        <span style={{ fontSize: 11, color: 'var(--text-dim)', fontStyle: 'italic', paddingRight: 4 }}>
                          Built-in
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 8, borderTop: '1px solid var(--border-primary)' }}>
              <button
                className="btn btn-secondary"
                onClick={closeManageTranslations}
                style={{ padding: '8px 18px', fontSize: 13, borderRadius: 6, cursor: 'pointer' }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const PIN_POPOVER_WIDTH = 340;

interface VersionPinsPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  versions: BibleVersion[];
  pinned: BibleVersion[];
  onPin: (id: string) => void;
  onUnpin: (id: string) => void;
  onMove: (index: number, delta: number) => void;
}

/**
 * Fills the five slots of the fast-version bar. The rows are the bar's own
 * order, so a move here is a move on the bar — the bar itself never grows, and
 * swapping a translation out is how a slot is reused.
 */
function VersionPinsPopover({
  isOpen,
  onClose,
  anchorRef,
  versions,
  pinned,
  onPin,
  onUnpin,
  onMove,
}: VersionPinsPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);

  /* Measured, not guessed: the rows grow with the pins, so a fixed estimate
     put the last row — and the add-translation select — past the bottom of the
     window on a full bar. */
  const measure = useCallback(() => {
    if (!anchorRef.current) return;
    const anchor = anchorRef.current.getBoundingClientRect();
    const margin = 12;
    const maxHeight = Math.min(520, window.innerHeight - margin * 2);
    const h = Math.min(popoverRef.current?.offsetHeight || maxHeight, maxHeight);
    const left = Math.max(margin, Math.min(anchor.right - PIN_POPOVER_WIDTH, window.innerWidth - PIN_POPOVER_WIDTH - margin));
    const spaceBelow = window.innerHeight - anchor.bottom - margin;
    const top = spaceBelow >= h
      ? Math.min(anchor.bottom + 8, window.innerHeight - h - margin)
      : Math.max(margin, anchor.top - h - 8);
    setPos((prev) => (prev && prev.top === top && prev.left === left && prev.maxHeight === maxHeight
      ? prev
      : { top, left, maxHeight }));
  }, [anchorRef]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [isOpen, measure]);

  useEffect(() => {
    if (!isOpen) return;
    const onClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onClickOutside, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onClickOutside, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onClose, anchorRef]);

  if (!isOpen) return null;
  /* First paint is a hidden pass below the anchor; the layout effect measures
     it and hands back the placed position. */
  const placement = pos ?? { top: 0, left: 0, maxHeight: Math.min(520, window.innerHeight - 24) };

  const available = versions.filter((version) => !pinned.some((chosen) => chosen.id === version.id));
  const slotButton = (label: string, glyph: string, disabled: boolean, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      style={{
        width: 24,
        height: 24,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'transparent',
        border: '1px solid var(--border-primary)',
        borderRadius: 5,
        color: 'var(--text-secondary)',
        fontSize: 12,
        lineHeight: 1,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.3 : 1,
        flexShrink: 0,
      }}
    >
      {glyph}
    </button>
  );

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Fast versions"
      style={{
        position: 'fixed',
        top: placement.top,
        left: placement.left,
        visibility: pos ? 'visible' : 'hidden',
        width: PIN_POPOVER_WIDTH,
        maxHeight: placement.maxHeight,
        overflowY: 'auto',
        zIndex: 100006,
        background: 'var(--bsp-surface, var(--bg-elevated))',
        border: '1px solid var(--border-primary)',
        borderRadius: 10,
        boxShadow: '0 18px 40px rgba(0, 0, 0, 0.5)',
        padding: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 750, color: 'var(--text-primary)' }}>Fast versions</span>
        <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{pinned.length} of {PIN_SLOTS}</span>
      </div>

      {pinned.length === 0 && (
        <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
          The bar is empty. Add up to {PIN_SLOTS} translations below.
        </span>
      )}

      {pinned.map((version, index) => (
        <div
          key={version.id}
          data-pin-row={index}
          data-pin-version={version.id}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 6px',
            background: 'var(--chrome-control)',
            border: '1px solid var(--border-primary)',
            borderRadius: 7,
          }}
        >
          <span style={{ width: 14, fontSize: 11, color: 'var(--text-dim)', flexShrink: 0 }}>{index + 1}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>{version.abbreviation}</div>
            <div style={{ fontSize: 10.5, color: 'var(--text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {version.name}
            </div>
          </div>
          {slotButton('Move up', '\u2191', index === 0, () => onMove(index, -1))}
          {slotButton('Move down', '\u2193', index === pinned.length - 1, () => onMove(index, 1))}
          {slotButton('Remove from the bar', '\u2715', false, () => onUnpin(version.id))}
        </div>
      ))}

      {pinned.length < PIN_SLOTS && available.length > 0 && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Add a translation</span>
          <select
            data-pin-add
            value=""
            onChange={(event) => {
              if (event.target.value) onPin(event.target.value);
            }}
            style={{
              height: 32,
              padding: '0 8px',
              background: 'var(--chrome-control)',
              border: '1px solid var(--border-primary)',
              borderRadius: 6,
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-ui)',
              fontSize: 12,
              outline: 'none',
            }}
          >
            <option value="">Choose…</option>
            {available.map((version) => (
              <option key={version.id} value={version.id}>
                {version.abbreviation} — {version.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {pinned.length >= PIN_SLOTS && (
        <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>
          All {PIN_SLOTS} slots are in use. Remove one to swap in another.
        </span>
      )}
    </div>,
    document.body,
  );
}

const styles: Record<string, React.CSSProperties> = {
  panel: { height: '100%', minHeight: 0 },
  versionLabelInput: {
    flex: 1,
    minWidth: 0,
    height: 30,
    padding: '0 9px',
    background: 'var(--bg-elevated)',
    border: '1px solid var(--border-primary)',
    borderRadius: 6,
    color: 'var(--text-primary)',
    fontFamily: 'var(--font-ui)',
    fontSize: 12.5,
    outline: 'none',
  },
  versionRowButton: {
    padding: '5px 11px',
    fontSize: 12,
    fontWeight: 600,
    color: 'var(--text-secondary)',
    background: 'var(--chrome-control)',
    border: '1px solid var(--border-primary)',
    borderRadius: 6,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    transition: 'all 0.15s ease',
  },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  h2: { ...type.title },
  segmented: { display: 'flex', gap: 6 },
  controlsRow: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'nowrap', minWidth: '100%' },
  versionSelect: {
    padding: '5px 10px',
    background: 'var(--chrome-control)',
    border: '1px solid var(--chrome-control)',
    borderRadius: 6,
    color: '#ffffff',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    outline: 'none',
  },
  pillGroup: {
    display: 'flex',
    background: 'var(--chrome-control)',
    borderRadius: 6,
    padding: 3,
    border: '1px solid var(--chrome-control)',
    flexShrink: 0,
    height: 34,
    boxSizing: 'border-box',
  },
  pillBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    padding: '0 14px',
    height: 28,
    border: 'none',
    borderRadius: 4,
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.15s ease',
    fontFamily: 'var(--font-ui)',
  },
  searchField: {
    position: 'relative',
    display: 'flex',
    flex: 1,
    minWidth: 140,
    height: 38,
  },
  /* Sits over the input, sharing its font and padding, so the typed text and
     the faint completion read as one line. */
  searchGhost: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    padding: '0 15px',
    pointerEvents: 'none',
    fontFamily: 'var(--font-ui)',
    fontSize: 13,
    whiteSpace: 'pre',
    overflow: 'hidden',
    color: 'var(--text-dim)',
    opacity: 0.7,
  },
  bookPickList: {
    position: 'fixed',
    zIndex: 4200,
    minWidth: 200,
    padding: 4,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    background: 'var(--bg-elevated)',
    border: '1px solid var(--border-primary)',
    borderRadius: 8,
    boxShadow: '0 14px 34px rgba(0, 0, 0, 0.5)',
    boxSizing: 'border-box',
  },
  bookPickRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '6px 9px',
    border: 'none',
    borderRadius: 5,
    background: 'transparent',
    color: 'var(--text-primary)',
    fontFamily: 'var(--font-ui)',
    fontSize: 12.5,
    textAlign: 'left',
    cursor: 'pointer',
  },
  bookPickRowActive: {
    background: 'rgba(56, 189, 248, 0.16)',
    color: '#38bdf8',
  },
  bookPickMeta: {
    fontSize: 10.5,
    color: 'var(--text-dim)',
  },
  searchInput: {
    flex: 1,
    height: 38,
    padding: '0 14px',
    background: 'var(--chrome-control)',
    border: '1px solid var(--border-primary)',
    borderRadius: 6,
    color: 'var(--text-primary)',
    fontSize: 13,
    outline: 'none',
    boxSizing: 'border-box',
    fontFamily: 'var(--font-ui)',
  },
  iconNavBtn: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 40,
    height: 38,
    background: 'var(--chrome-control)',
    border: '1px solid var(--border-primary)',
    borderRadius: 6,
    color: 'var(--text-primary)',
    fontSize: 16,
    cursor: 'pointer',
    transition: 'all 0.15s ease',
  },
  versionBar: { display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 },
  inlineToggle: { display: 'flex', alignItems: 'center', gap: 5, marginLeft: 6, ...type.caption, color: 'var(--text-secondary)' },
  secondarySelect: { width: 84, height: 28, padding: '2px 8px', ...type.secondary },
  chips: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 },
  grid: { display: 'flex', flexDirection: 'column', gap: 6 },
  verseButton: {
    border: '1px solid var(--border-primary)',
    background: 'var(--block-bg)',
    color: 'var(--text-primary)',
    borderRadius: 6,
    padding: '8px 12px',
    textAlign: 'left',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    fontFamily: 'var(--font-ui)',
  },
  verseRef: { ...type.caption, ...numeric, color: '#FF5500', fontWeight: fontWeight.bold },
  verseText: { fontSize: 13, lineHeight: 1.45, color: 'var(--text-primary)' },
  textMode: { minHeight: 360, height: '100%', resize: 'none', whiteSpace: 'pre-wrap', lineHeight: 1.55 },
  footerNote: { marginTop: 10, ...type.caption, color: 'var(--text-dim)' },
  liveBadge: { ...type.label, fontWeight: fontWeight.bold, padding: '2px 5px', borderRadius: 4, background: '#FF5500', color: '#fff', flexShrink: 0, lineHeight: 1.4, whiteSpace: 'nowrap' },
  previewBadge: { ...type.label, fontWeight: fontWeight.bold, padding: '2px 5px', borderRadius: 4, background: 'var(--tally-preview)', color: '#fff', flexShrink: 0, lineHeight: 1.4, whiteSpace: 'nowrap' },
  resultsHeading: {
    ...type.label,
    fontWeight: fontWeight.semibold,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    color: 'var(--text-dim)',
    padding: '2px 2px 4px',
  },
  confidence: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 12,
    fontWeight: 600,
    color: 'var(--tally-preview)',
    minWidth: 52,
    flexShrink: 0,
  },
  confidenceDot: {
    width: 6,
    height: 6,
    borderRadius: '50%',
    background: 'var(--tally-preview)',
    flexShrink: 0,
  },
  resultRef: { fontSize: 12, fontWeight: 700, color: '#FF5500', flexShrink: 0, whiteSpace: 'nowrap' },
  versionChip: {
    fontSize: 10,
    fontWeight: 600,
    color: 'var(--text-dim)',
    background: '#232221',
    border: '1px solid #262628',
    borderRadius: 6,
    padding: '1px 7px',
    flexShrink: 0,
    whiteSpace: 'nowrap',
  },
  mark: { background: 'rgba(255, 85, 0, 0.32)', color: '#ffffff', borderRadius: 3, padding: '0 2px' },
  highlightBadge: { ...type.label, fontWeight: fontWeight.bold, padding: '2px 5px', borderRadius: 4, background: '#FF5500', color: '#fff' },
};
