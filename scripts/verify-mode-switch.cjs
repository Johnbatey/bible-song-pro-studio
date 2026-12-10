const { app, BrowserWindow } = require('electron');
const { startFromDefaultLayout } = require('./lib/dock-layout.cjs');

const targetUrl = process.argv[2] || 'http://127.0.0.1:5173/';

async function wait(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  await app.whenReady();

  const win = new BrowserWindow({
    width: 1600,
    height: 900,
    show: false,
    webPreferences: {
      backgroundThrottling: false,
    },
  });

  // A render crash during unmount surfaces as an uncaught page error, not as a
  // failed assertion — collect them so the switch cases below can fail on it.
  const pageErrors = [];
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) pageErrors.push(message);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    pageErrors.push(`render-process-gone: ${details.reason}`);
  });

  // Start from the shipped arrangement rather than whatever bsp_dockLayout this
  // profile carries: the Program dock has to exist before the switch is measured.
  await startFromDefaultLayout(win, targetUrl);
  await wait(900);

  const result = await win.webContents.executeJavaScript(`(async () => {
    /* One frame for the style change and one for the paint after it. */
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const read = () => {
      /* .program-dock stopped existing in 4ee7563, when every panel became a
         dock — the Preview/Program pair has been .pv-dock ever since, which is
         why the line below already reaches for it. Reading the old selector
         returned null and collapsed the very first assertion, so this has been
         red since that refactor rather than telling anyone anything. */
      const pvDock = document.querySelector('.pv-dock');
      const programLabel = Array.from(document.querySelectorAll('.pv-dock *')).find((node) => /program/i.test(node.textContent || ''));
      const programSurface = document.querySelector('.pv-dock .program-surface');
      const basicButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent.trim() === 'Basic');
      const studioButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent.trim() === 'Studio');
      const programRect = pvDock?.getBoundingClientRect();
      const surfaceRect = programSurface?.getBoundingClientRect();
      return {
        hasBasicButton: Boolean(basicButton),
        hasStudioButton: Boolean(studioButton),
        programDock: programRect ? { w: programRect.width, h: programRect.height } : null,
        surface: surfaceRect ? { w: surfaceRect.width, h: surfaceRect.height } : null,
        hasProgramText: Boolean(programLabel),
      };
    };
    /* A reading once two frames agree, rather than a clock: the dock resizes on
       a React render, and 800 ms is only a guess at how long that takes on the
       machine that happens to be running. The limit is a hang guard, and the
       wait it took is reported with a failure. */
    const settled = async (timeoutMs = 5000) => {
      const startedAt = Date.now();
      let previous = read();
      await frame();
      let current = read();
      while (Date.now() - startedAt < timeoutMs) {
        if (JSON.stringify(current) === JSON.stringify(previous)) {
          return { state: current, waitedMs: Date.now() - startedAt };
        }
        previous = current;
        await frame();
        current = read();
      }
      return { state: current, waitedMs: Date.now() - startedAt };
    };
    const before = await settled();
    const basicButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent.trim() === 'Basic');
    basicButton?.click();
    const afterBasic = await settled();
    const studioButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent.trim() === 'Studio');
    studioButton?.click();
    const afterStudio = await settled();
    return {
      before: before.state, afterBasic: afterBasic.state, afterStudio: afterStudio.state,
      waits: { before: before.waitedMs, afterBasic: afterBasic.waitedMs, afterStudio: afterStudio.waitedMs },
      bodyText: document.body.innerText.slice(0, 2000),
    };
  })()`);

  for (const [label, state] of Object.entries({ before: result.before, afterBasic: result.afterBasic, afterStudio: result.afterStudio })) {
    const waited = `waited ${result.waits[label]} ms (limit 5000) for the dock to settle`;
    if (!state.programDock || state.programDock.w < 300 || state.programDock.h < 160) {
      throw new Error(`${label}: Program dock collapsed: ${JSON.stringify(state.programDock)} — ${waited}`);
    }
    if (!state.surface || state.surface.w < 200 || state.surface.h < 100) {
      throw new Error(`${label}: Program surface collapsed or missing: ${JSON.stringify(state.surface)} — ${waited}`);
    }
    if (!state.hasProgramText) {
      throw new Error(`${label}: Program label/content missing — ${waited}. Body: ${result.bodyText}`);
    }
  }

  // ── Mode switch while a slide scene is live ────────────────────────────────
  // The empty-state pass above only ever renders the standby branch, so it never
  // mounts ProgramSurface's dangerouslySetInnerHTML subtree. Seed a slide scene
  // first, then leave Studio: that is the path that unmounts a ProgramSurface
  // holding injected HTML, and it is where the removeChild crash lives.
  const withContent = await win.webContents.executeJavaScript(`(async () => {
    const store = window.__BSP_TEST__?.store;
    if (!store) return { skipped: 'no test seam' };
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const click = (label) => Array.from(document.querySelectorAll('button'))
      .find((b) => b.textContent.trim() === label)?.click();
    /* The value the check is about, once it has appeared, or null when the
       limit passes: the limit is a hang guard, not the measurement. */
    const untilInPage = async (test, timeoutMs = 5000) => {
      const startedAt = Date.now();
      while (Date.now() - startedAt < timeoutMs) {
        const value = test();
        if (value) return { value, waitedMs: Date.now() - startedAt };
        await frame();
      }
      return { value: null, waitedMs: Date.now() - startedAt };
    };
    /* A surface reading once two frames agree: the switch repaints on a React
       render, and a fixed sleep only guesses when that happens. */
    const reading = () => {
      const rect = document.querySelector('.pv-dock .program-surface')?.getBoundingClientRect();
      return { w: rect?.width || 0, h: rect?.height || 0,
        rootChildren: document.getElementById('root')?.childElementCount || 0 };
    };
    const settledReading = async (timeoutMs = 5000) => {
      const startedAt = Date.now();
      let previous = reading();
      await frame();
      let current = reading();
      while (Date.now() - startedAt < timeoutMs) {
        if (JSON.stringify(current) === JSON.stringify(previous)) {
          return { state: current, waitedMs: Date.now() - startedAt };
        }
        previous = current;
        await frame();
        current = reading();
      }
      return { state: current, waitedMs: Date.now() - startedAt };
    };

    // Every shape a live scene can take, since we do not yet know which one
    // desyncs React on unmount. 'slide-html' reproduces SlideEditor's
    // formatBody() output for a body with a blank line and a bullet: a stray
    // </p>, an unclosed <p>, a parentless <li>.
    const scenes = {
      'slide-html': { type: 'presentation', content: {
        text: 'Title Body line Point one',
        html: '<h1>Title</h1></p><p>Body line<br/><li>Point one</li>' } },
      'bible': { type: 'bible', content: {
        text: 'For God so loved the world', reference: 'John 3:16', version: 'KJV' } },
      'bible-compare': { type: 'bible', content: {
        text: 'For God so loved the world', reference: 'John 3:16', version: 'KJV',
        secondaryVerse: { text: 'For God loved the world so much', reference: 'John 3:16', version: 'NLT' } } },
      'song': { type: 'song', content: {
        text: 'Verse one line', credit: { title: 'Song', author: 'Author', ccli: '12345' } } },
      'video-bg': { type: 'media', content: { text: 'With video background' },
        background: { type: 'video', value: '/lowerthirds/none.mp4' } },
    };

    const results = [];
    for (const [name, partial] of Object.entries(scenes)) {
      const scene = { id: 'fixture-' + name, name: name, ...partial };
      for (const outputMode of ['fullscreen', 'lowerThird']) {
        store.getState().setMode('studio');
        store.getState().setOutputMode(outputMode);
        await frame();
        store.getState().projectScene(scene);
        store.getState().takeToProgram(false);
        /* Mounted means the surface is in the page, waited for rather than
           assumed: a take that never mounts has to fail here, not on a clock. */
        const mount = await untilInPage(() => Boolean(document.querySelector('.pv-dock .program-surface')), 5000);
        const mounted = Boolean(mount.value);

        click('Basic');
        const basic = await settledReading();
        const afterBasic = basic.state;

        click('Studio');
        const studio = await settledReading();
        const afterStudio = studio.state;

        results.push({
          case: name + '/' + outputMode, mounted, afterBasic, afterStudio,
          waits: { mount: mount.waitedMs, afterBasic: basic.waitedMs, afterStudio: studio.waitedMs },
        });
      }
    }
    return { results };
  })()`);

  if (withContent.skipped) {
    throw new Error(`Slide-scene case could not run: ${withContent.skipped}`);
  }
  for (const r of withContent.results) {
    if (!r.mounted) {
      throw new Error(`${r.case}: scene never mounted a program surface — waited ${r.waits.mount} ms (limit 5000) for it to appear`);
    }
    for (const [phase, state] of Object.entries({ afterBasic: r.afterBasic, afterStudio: r.afterStudio })) {
      const waited = `waited ${r.waits[phase]} ms (limit 5000) for the surface to settle`;
      if (state.rootChildren === 0) {
        throw new Error(`${r.case} ${phase}: React root emptied — the app blanked — ${waited}`);
      }
      if (state.w < 200 || state.h < 100) {
        throw new Error(`${r.case} ${phase}: Program surface collapsed: ${JSON.stringify(state)} — ${waited}`);
      }
    }
  }

  const fatal = pageErrors.filter((m) => /removeChild|NotFoundError|Minified React error|render-process-gone/i.test(m));
  if (fatal.length) {
    throw new Error(`Uncaught page error during mode switch:\n  ${fatal.join('\n  ')}`);
  }

  console.log('Studio/basic mode switch verified (empty state and live slide scene)');
  win.destroy();
  app.quit();
}

main().catch((error) => {
  console.error(error);
  /* app.exit, not quit + a deferred process.exit: quit can tear the process
     down first, which is how a failed check once reported success. */
  app.exit(1);
});
