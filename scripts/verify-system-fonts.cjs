#!/usr/bin/env electron
/* =========================================================================
   verify-system-fonts — every font in the song editor really draws
   -------------------------------------------------------------------------
   The report (issue #40): "not all the system fonts loading in song editor
   section. Partially loaded". The picker was built from font file names, so a
   file per weight or style became a "font" the system does not know — choosing
   "Advent Pro-Extra Light" changed nothing and the text fell back — and the
   list was checked with document.fonts.check, which answers true even for a
   name that does not exist.

   This opens the real song editor, reads the Typing Font list it builds, and
   measures every name in it: a family the computer draws has its own width, a
   name it does not know falls back and measures exactly like a name that does
   not exist. Every entry must draw. The count must stay a full list, so a
   filter that is too eager fails here too.

   Run: npm run verify:system-fonts   (needs a build in dist/)
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
/* A full list on this machine; the filter must not leave a stub. */
const MIN_SYSTEM_FAMILIES = 300;
const KNOWN = ['Helvetica', 'Arial', 'Times New Roman'];

if (!fs.existsSync(path.join(ROOT, 'dist/index.html'))) {
  console.error('system-fonts: dist/index.html is missing — run npm run build:renderer first');
  process.exit(1);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-fonts-check-'));
app.setPath('userData', profile);
require(path.join(ROOT, 'src/electron/main.cjs'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const read = (win, script) => win.webContents.executeJavaScript(script);
const failures = [];
function check(name, ok, detail) {
  if (ok) console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
}

/* Reads the song editor's own Typing Font select, then measures each option the
   same way the picker filters them: width against a name that cannot exist. */
const READ_FONTS = `(async () => {
  const label = Array.from(document.querySelectorAll('label'))
    .find((el) => (el.textContent || '').trim() === 'Typing Font');
  const select = label ? label.parentElement.querySelector('select') : null;
  if (!select) return JSON.stringify({ error: 'the Typing Font list is not on screen' });
  const groups = Array.from(select.querySelectorAll('optgroup')).map((group) => ({
    label: group.label,
    options: Array.from(group.querySelectorAll('option')).map((option) => option.value),
  }));
  const system = (groups.find((group) => /System/i.test(group.label)) || { options: [] }).options;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const SAMPLE = 'Wmqg 123 Rg';
  const width = (family) => {
    ctx.font = '24px ' + (family ? '"' + family.replace(/"/g, '') + '", ' : '') + '__bsp_probe__';
    return Math.round(ctx.measureText(SAMPLE).width * 1000) / 1000;
  };
  const none = width(null);
  const draws = async (name) => {
    if (Math.abs(width(name) - none) > 0.01) return true;
    try {
      const face = new FontFace('__probe__', 'local("' + name.replace(/"/g, '') + '")');
      await face.load();
      return true;
    } catch (_) {
      return false;
    }
  };
  const drawn = [];
  const fellBack = [];
  for (const name of system) {
    if (await draws(name)) drawn.push(name);
    else fellBack.push(name);
  }
  return JSON.stringify({
    groups: groups.map((group) => ({ label: group.label, count: group.options.length })),
    system,
    systemCount: system.length,
    drawnCount: drawn.length,
    fellBack,
    duplicates: system.filter((name, index) => system.indexOf(name) !== index),
  });
})()`;

async function main() {
  const op = await (async () => {
    for (let i = 0; i < 240; i += 1) {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed() || win.webContents.isLoading()) continue;
        if (!/index\.html/.test(win.webContents.getURL())) continue;
        if (await read(win, '!!(window.BSP && window.BSP.fonts)').catch(() => false)) return win;
      }
      await wait(300);
    }
    return null;
  })();
  if (!op) throw new Error('the operator window never exposed the bridge');
  await wait(1500);

  await read(op, `(() => {
    const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
    if (restore) restore.click();
    return true;
  })()`);
  const songs = await (async () => {
    for (let i = 0; i < 80; i += 1) {
      const clicked = await read(op, `(() => {
        const label = (el) => ((el.querySelector('.dock-tab__title') || el).textContent || '').trim();
        const tab = Array.from(document.querySelectorAll('.dock-tab')).find((el) => /Song/i.test(label(el)));
        if (!tab) return false;
        tab.click();
        return true;
      })()`).catch(() => false);
      if (clicked) return true;
      await wait(250);
    }
    return false;
  })();
  check('the Songs dock opens', songs);

  const created = await (async () => {
    for (let i = 0; i < 40; i += 1) {
      const clicked = await read(op, `(() => {
        const button = Array.from(document.querySelectorAll('button'))
          .find((el) => (el.textContent || '').trim() === '+ New');
        if (!button) return false;
        button.click();
        return true;
      })()`).catch(() => false);
      if (clicked) return true;
      await wait(250);
    }
    return false;
  })();
  check('a song can be made, so the editor opens', created);

  /* The font list sits in the editor's text workspace. */
  await read(op, `(() => {
    const button = Array.from(document.querySelectorAll('button'))
      .find((el) => (el.textContent || '').trim() === 'Text');
    if (button) button.click();
    return Boolean(button);
  })()`);
  await wait(1200);

  const raw = await (async () => {
    for (let i = 0; i < 60; i += 1) {
      const value = await read(op, READ_FONTS).catch(() => null);
      if (value && !/not on screen/.test(value)) return value;
      await wait(250);
    }
    return null;
  })();
  if (!raw) throw new Error('the Typing Font list never drew');
  const result = JSON.parse(raw);
  console.log(`  groups: ${JSON.stringify(result.groups)}`);

  check(
    'the list offers a full set of system families',
    result.systemCount >= MIN_SYSTEM_FAMILIES,
    `${result.systemCount} families (bar ${MIN_SYSTEM_FAMILIES})`,
  );
  check(
    'every system family in the list really draws',
    result.fellBack.length === 0,
    result.fellBack.length === 0 ? 'none falls back' : `${result.fellBack.length} fall back, e.g. ${result.fellBack.slice(0, 6).join(', ')}`,
  );
  check(
    'the list has no repeated family',
    result.duplicates.length === 0,
    result.duplicates.length === 0 ? 'none' : result.duplicates.join(', '),
  );
  const missing = KNOWN.filter((name) => !result.system.includes(name));
  check(
    'families this Mac has are in the list',
    missing.length === 0,
    missing.length === 0 ? KNOWN.join(', ') : `missing ${missing.join(', ')}`,
  );

  console.log(`  drawn ${result.drawnCount} of ${result.systemCount} system families`);
}

app.whenReady().then(async () => {
  try {
    await main();
  } catch (err) {
    console.error(`system-fonts: ${err && err.message ? err.message : err}`);
    failures.push('the check could not finish');
  }
  if (failures.length > 0) {
    console.log(`\nsystem-fonts: ${failures.length} failed — ${failures.join(', ')}`);
    app.exit(1);
  } else {
    console.log('\nsystem-fonts: every font the song editor offers draws');
    app.exit(0);
  }
});

setTimeout(() => {
  console.error('system-fonts: timed out');
  app.exit(1);
}, 240000).unref();
