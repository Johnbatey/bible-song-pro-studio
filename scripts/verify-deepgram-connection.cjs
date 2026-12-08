#!/usr/bin/env node
/* =========================================================================
   verify-deepgram-connection — whose socket is the live one
   -------------------------------------------------------------------------
   The Deepgram service is the other speech service that keeps something
   across runs: a live socket. Its handlers act on whatever `connection`
   holds, so a word from a socket that has already been replaced could act on
   the connection that replaced it. In practice an old socket's Close nulled
   the live connection and scheduled a second reconnect: audio then went
   nowhere while the panel still said "live", and the operator saw silence
   after switching engines and back.

   This drives the service with sockets it can open, close and speak for by
   hand, so no network, no API key and no waiting are involved.

     - a late Close from a replaced socket must not disturb the live one;
     - a late Error must not start a reconnect for a live connection;
     - a late transcript must not be passed on;
     - audio must keep going to the socket that is live.

   Run: node scripts/verify-deepgram-connection.cjs
   ========================================================================= */
'use strict';

const path = require('node:path');
const { EventEmitter } = require('node:events');
const { LiveTranscriptionEvents } = require('@deepgram/sdk');
const { createDeepgramService } = require(path.join(__dirname, '../src/electron/deepgram-service.cjs'));

const failures = [];
function check(name, ok, detail) {
  if (ok) console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
}

/* The SDK's own event names, so the test speaks the language the service
   listens in rather than a copy of it. */
const OPEN = LiveTranscriptionEvents.Open;
const CLOSE = LiveTranscriptionEvents.Close;
const ERROR = LiveTranscriptionEvents.Error;
const TRANSCRIPT = LiveTranscriptionEvents.Transcript;

/** Sockets the test opens by hand, in the shape the service expects. */
function createFakeSdk() {
  const sockets = [];
  const createClient = () => ({
    listen: {
      live: (options) => {
        const socket = new EventEmitter();
        socket.options = options;
        socket.sent = [];
        socket.send = (buffer) => socket.sent.push(buffer);
        socket.closed = false;
        socket.requestClose = () => { socket.closed = true; };
        sockets.push(socket);
        return socket;
      },
    },
  });
  return { sockets, createClient };
}

const events = [];
const sdk = createFakeSdk();
const service = createDeepgramService({ emit: (event) => events.push(event), createClient: sdk.createClient });

const state = () => service.status().state;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function transcript(text) {
  return { channel: { alternatives: [{ transcript: text, confidence: 0.9 }] }, is_final: true, speech_final: true };
}

(async () => {
  /* First run: connect, speak, then stop as an engine switch does. */
  const first = service.start({ apiKey: 'test-key' });
  check('the first run opens one socket', first.ok && sdk.sockets.length === 1, `sockets ${sdk.sockets.length}`);
  const oldSocket = sdk.sockets[0];
  oldSocket.emit(OPEN);
  check('the service goes live when the socket opens', state() === 'live', `state ${state()}`);
  check('audio goes to the live socket', service.sendAudio(Buffer.from([1, 2, 3])) === true && oldSocket.sent.length === 1);

  const stopped = service.stop();
  check('a stop reports idle and closes the socket', stopped.ok && stopped.status.state === 'idle' && oldSocket.closed === true, `state ${stopped.status.state}`);

  /* Second run: the app is back on Deepgram after being elsewhere. */
  const second = service.start({ apiKey: 'test-key' });
  const liveSocket = sdk.sockets[1];
  check('the second run opens a second socket', second.ok && sdk.sockets.length === 2, `sockets ${sdk.sockets.length}`);
  liveSocket.emit(OPEN);
  check('the second run goes live', state() === 'live', `state ${state()}`);

  /* The old socket now reports, as a dropped socket does. */
  oldSocket.emit(CLOSE, { code: 1006 });
  check('a late Close from the replaced socket leaves the live one alone', state() === 'live', `state ${state()}`);
  oldSocket.emit(ERROR, new Error('late error from the old socket'));
  check('a late Error from the replaced socket starts no reconnect', state() === 'live' && service.status().running === true, `state ${state()}, running ${service.status().running}`);

  const before = events.length;
  oldSocket.emit(TRANSCRIPT, transcript('Genesis chapter 1 verse 1 from the old socket'));
  const leaked = events.slice(before).some((event) => event.type === 'transcript');
  check('a transcript from the replaced socket is dropped', leaked === false, leaked ? 'it was passed on' : 'dropped');

  check(
    'audio still goes to the socket that is live',
    service.sendAudio(Buffer.from([4, 5, 6])) === true && liveSocket.sent.length === 1,
    `sent ${liveSocket.sent.length} to the live socket`,
  );

  liveSocket.emit(TRANSCRIPT, transcript('John chapter 3 verse 16'));
  const heard = events.filter((event) => event.type === 'transcript').map((event) => event.text);
  check('a transcript from the live socket is passed on', heard.includes('John chapter 3 verse 16'), JSON.stringify(heard));

  /* Nothing may open a third socket behind our back. */
  await sleep(80);
  check('no reconnect starts for a connection that is live', sdk.sockets.length === 2, `sockets ${sdk.sockets.length}`);

  /* And a real drop of the live socket still recovers as it must. */
  liveSocket.emit(CLOSE, { code: 1006 });
  check('a Close from the live socket still starts a reconnect', state() === 'reconnecting', `state ${state()}`);

  service.destroy();
  await sleep(10);

  if (failures.length > 0) {
    console.log(`deepgram-connection: ${failures.length} failed`);
    process.exit(1);
  }
  console.log('deepgram-connection: all checks passed');
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
