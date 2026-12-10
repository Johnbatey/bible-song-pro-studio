/* A slide parse that is already running must not be handed to a caller asking
   for the slide *after* its part was rewritten — that is what an edit restore
   and an undo do, and joining the older parse would hand back the slide as it
   was before the operator's change. */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import JSZip from 'jszip';

/* The two dependencies that would need a real package and a real layout/mater
   chain. Everything between them — the queue, the publish guard — is the code
   under test. */
vi.mock('../../src/renderer/slide-engine/core/zip-io', () => ({
  getRelationshipEntriesForPart: async () => [],
  loadXmlDocFromZip: async () => null,
}));

/* happy-dom does not parse application/xml, and the real parser only needs the
   slide's text from the document to reach the code under test. */
class FakeXmlParser {
  parseFromString(text: string) {
    const empty = Object.assign([], { length: 0 });
    return {
      documentElement: { textContent: text },
      getElementsByTagName: () => empty,
      getElementsByTagNameNS: () => empty,
      querySelector: () => null,
    };
  }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
globalThis.DOMParser = FakeXmlParser as any;

const parsed: Array<{ xml: string; shapes: Array<{ marker: string }> }> = [];
vi.mock('../../src/renderer/slide-engine/parser/slide-parser', () => ({
  parsePptxSlideXmlDoc: async (doc: unknown) => {
    const xml = String((doc as { documentElement?: { textContent?: string } }).documentElement?.textContent || '');
    parsed.push({ xml, shapes: [{ marker: xml }] });
    return [{ kind: 'text', marker: xml }];
  },
}));

const { ensureModifierSlideParsed } = await import('../../src/renderer/slide-engine/parser/presentation');
const { state } = await import('../../src/renderer/slide-engine/state');

const FILENAME = 'ppt/slides/slide1.xml';

function deckWith(xml: string) {
  const zip = new JSZip();
  zip.file(FILENAME, `<p:sld><p:cSld><p:spTree><p:sp><p:txBody>${xml}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  state.loadedPptxZip = zip;
  state.slides = [{
    id: 1,
    kind: 'pptx',
    filename: FILENAME,
    backgroundColor: '#000000',
    shapes: [],
    xmlDoc: null,
    parsed: false,
  }];
  return zip;
}

describe('slide parse dedupe', () => {
  beforeEach(() => {
    parsed.length = 0;
  });

  it('shares one parse between callers that ask for the same part', async () => {
    deckWith('first');
    const a = ensureModifierSlideParsed(0);
    const b = ensureModifierSlideParsed(0);
    const [ra, rb] = await Promise.all([a, b]);
    expect(parsed).toHaveLength(1);
    expect(ra).toBe(rb);
  });

  it('does not serve a parse that began before the part was rewritten', async () => {
    const zip = deckWith('first');
    const stale = ensureModifierSlideParsed(0);

    /* An undo or an edit restore: rewrite the part, mark the record unparsed. */
    zip.file(FILENAME, '<p:sld><p:cSld><p:spTree><p:sp><p:txBody>second</p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
    state.slides[0].parsed = false;

    const fresh = ensureModifierSlideParsed(0);

    const [, published] = await Promise.all([stale, fresh]);
    const which = (marker: string) => (marker.includes('second') ? 'second' : 'first');
    /* Two parses, in the order asked for: the second read the rewritten part. */
    expect(parsed.map((p) => which(p.shapes[0].marker))).toEqual(['first', 'second']);
    expect(which((published as unknown as { shapes: Array<{ marker: string }> }).shapes[0].marker)).toBe('second');
    /* The stale parse must not have published over the fresh record. */
    expect(state.slides[0].parsed).toBe(true);
    const shapes = state.slides[0].shapes as unknown as Array<{ marker: string }>;
    expect(which(shapes[0].marker)).toBe('second');
  });
});
