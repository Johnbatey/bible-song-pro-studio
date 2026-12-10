/* ── scripts/headless-desktop.cjs ───────────────────────────────────────────
 *
 * The helper that decides whether a check ran on a runner with no desktop. Its
 * three jobs are worth pinning here rather than trusting a hand run: which
 * session names count as headless, that BSP_CI_REQUIRE_DESKTOP=1 overrides them,
 * and that a reported run leaves through exit 0 — "not tested here" must never
 * turn into a non-zero step, and never into a crash.
 * ────────────────────────────────────────────────────────────────────────── */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { headlessReason, reportHeadless } = require('../scripts/headless-desktop.cjs');

const realPlatform = process.platform;
const saved = {};
for (const key of ['SESSIONNAME', 'BSP_CI_REQUIRE_DESKTOP', 'GITHUB_STEP_SUMMARY']) saved[key] = process.env[key];

const setPlatform = (value) => Object.defineProperty(process, 'platform', { value, configurable: true });
const setSession = (value) => {
  if (value === undefined) delete process.env.SESSIONNAME;
  else process.env.SESSIONNAME = value;
};

let dir;

beforeEach(() => {
  setPlatform('win32');
  setSession(undefined);
  delete process.env.BSP_CI_REQUIRE_DESKTOP;
  delete process.env.GITHUB_STEP_SUMMARY;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-headless-'));
});

afterEach(() => {
  setPlatform(realPlatform);
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

/* Collects what the report printed and the exit code it would have used. */
function capture(options) {
  const codes = [];
  const lines = [];
  const realWarn = console.warn;
  console.warn = (...args) => lines.push(args.join(' '));
  try {
    reportHeadless({ ...options, exit: (code) => codes.push(code) });
  } finally {
    console.warn = realWarn;
  }
  return { codes, text: lines.join('\n') };
}

describe('headlessReason', () => {
  it('reports a Windows session with no SESSIONNAME', () => {
    expect(headlessReason()).toMatch(/SESSIONNAME is not set/);
  });

  it('reports the service session whatever its case', () => {
    setSession('Services');
    expect(headlessReason()).toMatch(/service session/);
    setSession('services');
    expect(headlessReason()).toMatch(/service session/);
  });

  it('treats Console as an interactive desktop', () => {
    setSession('Console');
    expect(headlessReason()).toBeNull();
  });

  it('treats an RDP session as interactive', () => {
    setSession('RDP-Tcp#7');
    expect(headlessReason()).toBeNull();
  });

  it('only speaks for Windows', () => {
    setPlatform('darwin');
    expect(headlessReason()).toBeNull();
    setPlatform('linux');
    setSession('Services');
    expect(headlessReason()).toBeNull();
  });

  it('yields to BSP_CI_REQUIRE_DESKTOP=1', () => {
    process.env.BSP_CI_REQUIRE_DESKTOP = '1';
    expect(headlessReason()).toBeNull();
  });
});

describe('reportHeadless', () => {
  it('exits 0 exactly once', () => {
    const { codes } = capture({ title: 'Audience close', reason: 'no desktop' });
    expect(codes).toEqual([0]);
  });

  it('annotates the warning with the title and the evidence', () => {
    const { text } = capture({ title: 'Windows shutdown (#24)', reason: 'no desktop' });
    expect(text).toMatch(/^::warning::/);
    expect(text).toContain('Windows shutdown (#24)');
    expect(text).toContain('evidence: no desktop');
    expect(text).toContain('nothing was tested here');
  });

  it('names no window it cannot see', () => {
    const { text } = capture({ title: 'Audience close', reason: 'no desktop' });
    expect(text).not.toMatch(/never reached its main window/i);
  });

  it('writes a job summary with the title and the reason', () => {
    const summary = path.join(dir, 'summary.md');
    process.env.GITHUB_STEP_SUMMARY = summary;
    capture({ title: 'Audience close', reason: 'SESSIONNAME is not set' });
    const body = fs.readFileSync(summary, 'utf8');
    expect(body).toContain('### Audience close');
    expect(body).toContain('SESSIONNAME is not set');
    expect(body).toContain('Nothing was tested here.');
  });

  it('keeps only the tail of the app output', () => {
    const { text } = capture({ title: 'Audience close', reason: 'no desktop', output: `${'x'.repeat(4000)}LAST LINE` });
    expect(text).toContain('LAST LINE');
    expect(text).not.toContain('x'.repeat(2000));
  });

  it('still exits 0 when the summary cannot be written', () => {
    process.env.GITHUB_STEP_SUMMARY = dir; /* a directory, so the append fails */
    const { codes } = capture({ title: 'Audience close', reason: 'no desktop' });
    expect(codes).toEqual([0]);
  });
});
