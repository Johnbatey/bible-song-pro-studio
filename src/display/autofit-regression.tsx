import React from 'react';
import { createRoot } from 'react-dom/client';
import { ProgramSurface, type ProgramSurfaceState } from '../renderer/components/display/ProgramSurface';
import { createDefaultTheme } from '../renderer/utils/defaultTheme';
import type { BibleDisplayOptions } from '../renderer/types';
import { installFontFaces } from '../shared/display-fonts';
import './autofit-regression.css';

/* The regression for measured auto-fit: passages long enough that the size the
   theme asks for cannot possibly fit, at both output modes, single and dual
   version. If fitting stops working the text stays at the configured size and
   overflows the 1920x1080 frame; verify-program-surface.cjs reads the rendered
   font sizes and the scroll extents back and fails on it.

   The text is the shipped KJV/ASV wording, not a stand-in: the number of lines
   it wraps to is what the fit is measured against. */
installFontFaces(window.location.origin);

const KJV_ESTHER_8_5 =
  "And said, If it please the king, and if I have favour in his sight, and the thing seem right before the king, and I be pleasing in his eyes, let it be written to reverse the letters devised by Haman the son of Hammedatha the Agagite, which he wrote to destroy the Jews which are in all the king's provinces:";

const ASV_ESTHER_8_5 =
  'And she said, If it please the king, and if I have found favor in his sight, and the thing seem right before the king, and I be pleasing in his eyes, let it be written to reverse the letters devised by Haman, the son of Hammedatha the Agagite, which he wrote to destroy the Jews that are in all the king’s provinces:';

const KJV_ESTHER_8_9 =
  "Then were the king's scribes called at that time in the third month, that is, the month Sivan, on the three and twentieth day thereof; and it was written according to all that Mordecai commanded unto the Jews, and to the lieutenants, and the deputies and rulers of the provinces which are from India unto Ethiopia, an hundred twenty and seven provinces, unto every province according to the writing thereof, and unto every people after their language, and to the Jews according to their writing, and according to their language.";

/* A word with no break opportunity in it is the case line counting cannot see:
   the text has nowhere to wrap, so the only thing that keeps it on the frame is
   the font coming down. This token is not scripture and is not meant to be —
   45 characters at the configured 140px measures several times the frame's
   width, which makes width, not height, the reason to shrink. */
const UNBREAKABLE_WORD = 'Pneumonoultramicroscopicsilicovolcanoconiosis';

/* The vertical case, which is the ordinary one. A passage taller than the frame
   has every line able to break at a word, so width is never the reason to
   shrink: at the configured 140px these three verses are roughly five frames
   of text, and only the height measurement can keep them on screen. The verse
   is repeated rather than invented — the point here is line count. */
const LONG_PASSAGE = [KJV_ESTHER_8_5, KJV_ESTHER_8_9, KJV_ESTHER_8_5].join('\n\n');

/* A song stanza is the same shape as a passage — many lines, no long word — and
   is fitted by the same code, so it is covered here too rather than trusted to
   follow. Twelve lines of a public-domain hymn at the default 76px is taller
   than the frame. */
const SONG_STANZAS = [
  'Amazing grace! how sweet the sound,\nThat saved a wretch like me!\nI once was lost, but now am found,\nWas blind, but now I see.',
  "'Twas grace that taught my heart to fear,\nAnd grace my fears relieved;\nHow precious did that grace appear\nThe hour I first believed!",
  "Through many dangers, toils and snares,\nI have already come;\n'Tis grace hath brought me safe thus far,\nAnd grace will lead me home.",
].join('\n\n');

interface AutoFitCase {
  id: string;
  label: string;
  state: ProgramSurfaceState;
  /** Rendered with no box at all until the verifier reveals it: the state a
      dock panel whose tab is inactive, or the stage's program pane while it is
      hidden in confidence mode, is in when it first mounts. A fit measured
      against a zero-height frame is the one way a long verse still reaches the
      screen too large. */
  revealLater?: boolean;
}

const fullscreenBase = {
  outputMode: 'fullscreen' as const,
  bgFill: '#0b0e14',
  fontSize: 140,
  referenceFontSize: 42,
};

const lowerThirdBase = {
  outputMode: 'lowerThird' as const,
  bgFill: 'transparent',
  fontSize: 80,
  referenceFontSize: 24,
};

/* A theme saved before the Bible "Shrink to Fit" row was removed still carries
   bibleOptions.autoShrink: false in its stored JSON. The field is gone from the
   model and nothing reads it, so this case is the proof that such a theme gets
   the full fit — width as well as height — exactly like a new one. The cast
   writes the retired field back into the theme object deliberately. */
function retiredShrinkFlagTheme() {
  const theme = createDefaultTheme();
  return {
    ...theme,
    bibleOptions: { ...theme.bibleOptions!, autoShrink: false } as BibleDisplayOptions,
  };
}

export const autoFitCases: AutoFitCase[] = [
  {
    id: 'esther-8-9-fullscreen',
    label: 'Esther 8:9 — fullscreen',
    state: {
      ...fullscreenBase,
      scene: {
        id: 'autofit-esther-8-9-fs',
        name: 'Esther 8:9',
        type: 'bible',
        content: { text: KJV_ESTHER_8_9, reference: 'Esther 8:9', version: 'KJV' },
      },
    },
  },
  {
    id: 'esther-8-9-lower-third',
    label: 'Esther 8:9 — lower third',
    state: {
      ...lowerThirdBase,
      scene: {
        id: 'autofit-esther-8-9-lt',
        name: 'Esther 8:9',
        type: 'bible',
        content: { text: KJV_ESTHER_8_9, reference: 'Esther 8:9', version: 'KJV' },
      },
    },
  },
  {
    id: 'esther-8-5-dual-fullscreen',
    label: 'Esther 8:5 — dual version, fullscreen',
    state: {
      ...fullscreenBase,
      scene: {
        id: 'autofit-esther-8-5-dual-fs',
        name: 'Esther 8:5 (KJV/ASV)',
        type: 'bible',
        content: {
          text: KJV_ESTHER_8_5,
          reference: 'Esther 8:5',
          version: 'KJV/ASV',
          secondaryVerse: { text: ASV_ESTHER_8_5, reference: 'Esther 8:5', version: 'ASV' },
        },
      },
    },
  },
  {
    id: 'long-word-fullscreen',
    label: 'Unbreakable word — fullscreen',
    state: {
      ...fullscreenBase,
      scene: {
        id: 'autofit-long-word-fs',
        name: 'Long word stress',
        type: 'bible',
        content: { text: UNBREAKABLE_WORD, reference: 'Stress 1:1', version: 'FIXTURE' },
      },
    },
  },
  {
    id: 'long-word-lower-third',
    label: 'Unbreakable word — lower third',
    state: {
      ...lowerThirdBase,
      scene: {
        id: 'autofit-long-word-lt',
        name: 'Long word stress',
        type: 'bible',
        content: { text: UNBREAKABLE_WORD, reference: 'Stress 1:1', version: 'FIXTURE' },
      },
    },
  },
  {
    id: 'esther-8-5-dual-lower-third',
    label: 'Esther 8:5 — dual version, lower third',
    state: {
      ...lowerThirdBase,
      scene: {
        id: 'autofit-esther-8-5-dual-lt',
        name: 'Esther 8:5 (KJV/ASV)',
        type: 'bible',
        content: {
          text: KJV_ESTHER_8_5,
          reference: 'Esther 8:5',
          version: 'KJV/ASV',
          secondaryVerse: { text: ASV_ESTHER_8_5, reference: 'Esther 8:5', version: 'ASV' },
        },
      },
    },
  },
  {
    id: 'long-passage-fullscreen',
    label: 'Long passage — fullscreen',
    state: {
      ...fullscreenBase,
      scene: {
        id: 'autofit-long-passage-fs',
        name: 'Esther 8:5, 8:9',
        type: 'bible',
        content: { text: LONG_PASSAGE, reference: 'Esther 8:5, 8:9', version: 'KJV' },
      },
    },
  },
  {
    id: 'long-passage-lower-third',
    label: 'Long passage — lower third',
    state: {
      ...lowerThirdBase,
      scene: {
        id: 'autofit-long-passage-lt',
        name: 'Esther 8:5, 8:9',
        type: 'bible',
        content: { text: LONG_PASSAGE, reference: 'Esther 8:5, 8:9', version: 'KJV' },
      },
    },
  },
  {
    id: 'long-lyrics-fullscreen',
    label: 'Long song stanza — fullscreen',
    state: {
      outputMode: 'fullscreen',
      bgFill: '#0b0e14',
      scene: {
        id: 'autofit-long-lyrics-fs',
        name: 'Amazing Grace — verses 1-3',
        type: 'song',
        content: { text: SONG_STANZAS, reference: 'Amazing Grace' },
      },
    },
  },
  {
    id: 'esther-8-9-shrink-off-fullscreen',
    label: 'Esther 8:9 — fullscreen, theme saved with the retired shrink flag',
    state: {
      ...fullscreenBase,
      theme: retiredShrinkFlagTheme(),
      scene: {
        id: 'autofit-esther-8-9-shrink-off',
        name: 'Esther 8:9',
        type: 'bible',
        content: { text: KJV_ESTHER_8_9, reference: 'Esther 8:9', version: 'KJV' },
      },
    },
  },
  {
    id: 'revealed-passage-fullscreen',
    label: 'Long passage — surface revealed after mounting hidden',
    revealLater: true,
    state: {
      ...fullscreenBase,
      scene: {
        id: 'autofit-revealed-passage-fs',
        name: 'Esther 8:5, 8:9',
        type: 'bible',
        content: { text: LONG_PASSAGE, reference: 'Esther 8:5, 8:9', version: 'KJV' },
      },
    },
  },
];

function AutoFitRegression() {
  return (
    <main>
      {autoFitCases.map((item) => (
        <section
          className="autofit-case"
          data-case={item.id}
          key={item.id}
          hidden={item.revealLater || undefined}
        >
          <div className="autofit-label">{item.label}</div>
          <div className="autofit-frame">
            <ProgramSurface state={item.state} />
          </div>
        </section>
      ))}
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Auto-fit regression root missing');
createRoot(root).render(<AutoFitRegression />);
