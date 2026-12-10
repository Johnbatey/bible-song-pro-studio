#!/usr/bin/env node
/**
 * The blanking that keeps a stopped NDI feed from freezing on its last frame.
 *
 * A receiver holds the last frame after its sender disappears, so the sender
 * blanks the wire before it goes: transparent BGRA frames, paced at the feed's
 * rate, then destroy. Stop and quit both await it, or the burst would be cut off
 * before a receiver ever saw it.
 *
 * The frame builder and the pacing are pure (`src/electron/ndi-blank-frame.cjs`),
 * so this runs in plain Node with no runtime and no receiver. It also reads the
 * service and the quit path, because pacing that is right but no longer awaited
 * is the same bug wearing a different hat.
 *
 *   npm run verify:ndi-feed-blank
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const {
  DEFAULT_BLANK_FLUSH_MS,
  buildBlankFrame,
  flushBlankFrames,
} = require(path.join(ROOT, 'src/electron/ndi-blank-frame.cjs'));

function fail(message) {
  throw new Error(message);
}

function check(condition, message) {
  if (!condition) fail(message);
}

const results = [];

async function main() {
  /* 1. The frame is the layout the service sends: BGRA, transparent, correctly
     sized. A frame that is not all-zero would paint over the production instead
     of clearing the feed. */
  {
    const frame = buildBlankFrame(1920, 1080);
    check(Buffer.isBuffer(frame), 'frame must be a Buffer');
    check(
      frame.length === 1920 * 1080 * 4,
      `frame must be BGRA: expected ${1920 * 1080 * 4} bytes, got ${frame.length}`,
    );
    const peak = frame.reduce((max, byte) => (byte > max ? byte : max), 0);
    check(peak === 0, `frame must be fully transparent (every byte 0), found ${peak}`);
    results.push('frame: 1920×1080 BGRA, every byte zero (transparent)');
  }

  /* 2. Odd sizes and missing sizes still produce a usable frame: the feed width
     comes from settings, and a 0 must not allocate nothing. */
  {
    check(buildBlankFrame(1280, 720).length === 1280 * 720 * 4, '720p frame size');
    check(buildBlankFrame(0, 0).length === 1920 * 1080 * 4, 'missing dimensions fall back to 1920×1080');
    check(buildBlankFrame(undefined, 1080).length === 1920 * 1080 * 4, 'a missing width falls back, not NaN');
    results.push('frame: 720p exact, missing dimensions fall back to 1920×1080');
  }

  /* 3. A flush sends frames at the feed's rate for about the flush duration, and
     reuses one buffer rather than allocating 8 MB per frame. */
  {
    const sent = [];
    const waits = [];
    const count = await flushBlankFrames({
      width: 1280,
      height: 720,
      fps: 30,
      durationMs: 300,
      send: (buffer) => { sent.push(buffer); return true; },
      wait: async (ms) => { waits.push(ms); },
    });
    check(count === sent.length, `flush should report what it sent: reported ${count}, sent ${sent.length}`);
    check(count === 9, `300 ms at 30 fps should be 9 frames, got ${count}`);
    check(sent.every((b) => b === sent[0]), 'flush must reuse one buffer, not allocate per frame');
    check(waits.length === count - 1, `flush should pace between frames only: ${waits.length} waits for ${count} frames`);
    check(
      waits.every((ms) => Math.round(ms) === 33),
      `flush interval should be one frame at 30 fps, got ${JSON.stringify(waits)}`,
    );
    results.push(`pacing: 300 ms at 30 fps → ${count} frames, one reused buffer, 33 ms apart`);
  }

  /* 4. The default duration is the one the quit path budgets for. */
  {
    check(
      DEFAULT_BLANK_FLUSH_MS >= 400 && DEFAULT_BLANK_FLUSH_MS <= 1000,
      `unexpected flush duration ${DEFAULT_BLANK_FLUSH_MS}`,
    );
    results.push(`default flush: ${DEFAULT_BLANK_FLUSH_MS} ms`);
  }

  /* 5. A sender that is already gone stops the flush instead of spinning, and a
     throw from the library ends it too. */
  {
    const stoppedEarly = await flushBlankFrames({
      width: 64,
      height: 64,
      fps: 60,
      durationMs: 500,
      send: () => false,
      wait: async () => {},
    });
    check(stoppedEarly === 0, `a dead sender should send nothing, got ${stoppedEarly}`);

    let attempts = 0;
    const afterThrow = await flushBlankFrames({
      width: 64,
      height: 64,
      fps: 30,
      durationMs: 1000,
      send: (buffer) => {
        attempts += 1;
        if (attempts === 2) throw new Error('sender gone');
        return buffer.length > 0;
      },
      wait: async () => {},
    });
    check(afterThrow === 1, `a throwing sender should end the flush after its last good frame, got ${afterThrow}`);
    check(attempts === 2, `the flush should stop trying once the library throws, tried ${attempts}`);

    const noSend = await flushBlankFrames({ width: 64, height: 64, fps: 30 });
    check(noSend === 0, 'flush without a send function should be a no-op');
    results.push('failure: a dead or throwing sender ends the flush instead of looping');
  }

  /* 6. Wiring: the service blanks before destroying, and both stop paths are
     awaited so the burst is not cut off. */
  {
    const serviceSource = fs.readFileSync(path.join(ROOT, 'src/electron/ndi-service.cjs'), 'utf8');
    check(
      serviceSource.includes("require('./ndi-blank-frame.cjs')"),
      'ndi-service must use the blank-frame helper',
    );
    const stopBody = serviceSource.slice(serviceSource.indexOf('async function stopFeed'));
    check(stopBody.includes('await flushBlankFrames('), 'stopFeed must await the blank flush');
    check(
      stopBody.indexOf('await flushBlankFrames(') < stopBody.indexOf('sendDestroy('),
      'the flush must happen before the sender is destroyed, or nothing is left to send it',
    );
    check(serviceSource.includes('async function stopAll'), 'stopAll must await each feed’s flush');
    check(serviceSource.includes('await stopAll()'), 'destroy must await the flush before tearing the library down');
    check(
      serviceSource.includes('blankedFrames'),
      'stopFeed should report how many frames it blanked, so a live check can see the burst',
    );

    const mainSource = fs.readFileSync(path.join(ROOT, 'src/electron/main.cjs'), 'utf8');
    check(
      /ipcMain\.handle\('ndi:stopFeed', async[\s\S]{0,300}await ndiService\?\.stopFeed\(/.test(mainSource),
      'the stop-feed IPC must await the flush before answering the renderer',
    );
    check(
      /ipcMain\.handle\('ndi:stop', async[\s\S]{0,300}await ndiService\?\.stopAll\(/.test(mainSource),
      'the stop-all IPC must await the flush',
    );
    check(
      mainSource.includes("app.on('will-quit', (event) =>") && mainSource.includes('event.preventDefault()'),
      'will-quit must hold the quit while the flush runs — a vanishing sender is what freezes the last frame',
    );
    check(
      mainSource.includes('DEFAULT_BLANK_FLUSH_MS + 900'),
      'the hard-exit fallback must outlast the flush, not cut it off',
    );
    results.push('wiring: flush before destroy, awaited by stop, quit held while it runs');
  }

  console.log(`NDI feed blanking verified (${results.length} checks):`);
  results.forEach((line) => console.log(`  · ${line}`));
  console.log('A stopped or closed feed sends transparent frames before it goes, so receivers stop holding the last verse.');
}

main().catch((err) => {
  console.error(`✗ NDI feed blanking: ${err.message}`);
  process.exit(1);
});
