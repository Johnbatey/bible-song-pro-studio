import { useEffect, useRef, useState, useCallback } from 'react';
import { useAppStore } from '../stores/appStore';
import { startAudioCapture, toPcm16Buffer, STT_SAMPLE_RATE, type AudioCaptureHandle, type AudioDspOptions } from '../services/audio-capture';
import { createLiveAudioPump } from '../services/live-audio-pump';
import { passOutcome } from '../services/live-pass';
import { createDetectionGate } from '../services/detection-gate';
import { handoffOnReplacement, rememberCloseMatch, type BestSlot, type CloseMatch } from '../services/close-match-history';
import type { AudioInputDevice, BibleSearchResult, Scene, SttState, SttStatus, VerseDetection, WordStudyEntry, LocalModelStatus, LocalModelChoice } from '../types';
import { useSpeechModels } from '../hooks/useSpeechModels';
import { requestBibleSync } from '../utils/bible-sync';
import { WordStudyCard } from './WordStudyCard';
import { type, fontWeight, numeric } from '../styles/type';
import { Block } from './Block';
import { SlidingSwitch } from './SlidingSwitch';
import { CustomDropdown } from './CustomDropdown';
import { AppleToggle } from './AppleToggle';
import { PanelSplitter } from './PanelSplitter';
import { SongDeck } from './song/SongDeck';
import { CloseMatchHistory } from './CloseMatchHistory';
import { AudioDspPopover } from './AudioDspPopover';
import { useBarPosition, MoveBarButton } from '../hooks/useBarPosition';
import { detectSongs, type SongDetection } from '../utils/song-detection';
import { useI18n } from '../../i18n/useI18n';

/** Short enough to feel live, while still giving Whisper/Moonshine full speech and reference context. */
const LOCAL_CHUNK_SECONDS = 2.0;
const DETECT_DEBOUNCE_MS = 60;
/** Focused active utterance window for high-precision live matching without historical sermon pollution. */
const DETECT_WINDOW_WORDS = 18;
/** Roughly an hour of speech; the panel only ever shows the tail anyway. */
const TRANSCRIPT_MAX_CHARS = 20000;

const STATE_COLORS: Record<SttState, string> = {
  idle: 'var(--text-dim)',
  connecting: 'var(--tally-hold)',
  live: 'var(--tally-preview)',
  reconnecting: 'var(--tally-hold)',
  stalled: 'var(--tally-fault)',
  error: 'var(--tally-fault)',
};

export function LiveScripturePanel() {
  const { t } = useI18n();
  const live = useAppStore((s) => s.liveScripture);
  const setLive = useAppStore((s) => s.setLiveScripture);
  const setTranscription = useAppStore((s) => s.setTranscription);
  const projectScene = useAppStore((s) => s.projectScene);
  const songs = useAppStore((s) => s.songs);
  const currentBibleVersion = useAppStore((s) => s.currentBibleVersion);

  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [version, setVersion] = useState('follow_bible');
  const [versions, setVersions] = useState<Array<{ id: string; abbreviation: string; name: string }>>([]);
  const [engine, setEngine] = useState<'local' | 'deepgram'>('local');
  const engineRef = useRef<'local' | 'deepgram'>('local');
  const [aiStatus, setAiStatus] = useState<LocalModelStatus | null>(null);
  /* The recognisers an operator can pick, with the one download flow: this is
     where Parakeet appears in the engine row, and where its 640 MB fetch is
     started, watched and cancelled. */
  const speech = useSpeechModels();
  const refreshSpeech = speech.refresh;
  const [sttStatus, setSttStatus] = useState<SttStatus | null>(null);
  const [keyConfigured, setKeyConfigured] = useState(false);

  const refreshAiStatus = useCallback(async () => {
    const status = await window.BSP?.ai?.status?.().catch(() => null);
    if (status?.engines?.onnx) setAiStatus(status.engines.onnx as LocalModelStatus);
    await refreshSpeech();
  }, [refreshSpeech]);

  useEffect(() => {
    refreshAiStatus();
  }, [refreshAiStatus]);
  // A notice reports either a fault or a plain fact, and it is coloured as
  // whichever it is. There is no warning colour in this system and inventing
  // one would put a sixth hue next to a five-state tally.
  const [notice, setNotice] = useState<{ text: string; tone: 'fault' | 'info' }>({ text: '', tone: 'info' });
  const reportFault = (text: string) => setNotice({ text, tone: 'fault' });
  const reportInfo = (text: string) => setNotice({ text, tone: 'info' });
  /* The ranked detections live in the shared slice, with the rest of what the
     card shows: the confidence, the match tier and the two projection switches
     under Best Match all read them, and a popped-out Live dock used to have
     none of it until a detection happened in that window. */
  const rankedDetections: VerseDetection[] = live.detections || [];
  /* Verses that were best match and then were replaced. Panel history only:
     it is never cleared by a window, a new best match or a wall change, and
     only the cap pushes a row out. See services/close-match-history. */
  const [closeMatches, setCloseMatches] = useState<CloseMatch[]>([]);
  const [clockMs, setClockMs] = useState(() => Date.now());
  const lastBestSlotRef = useRef<BestSlot | null>(null);
  const detectionIsFinal = Boolean(live.detectionsAreFinal);
  const [detectionLatencyMs, setDetectionLatencyMs] = useState(0);
  const [songMatches, setSongMatches] = useState<SongDetection[]>([]);
  const [pickedSongId, setPickedSongId] = useState<string | null>(null);
  const [activeWordStudy, setActiveWordStudy] = useState<WordStudyEntry | null>(null);
  const { position: barPosition, move: moveBar } = useBarPosition('bsp_liveBarPosition', 'top');
  const [primaryWidth, setPrimaryWidth] = useState<number>(() => {
    const saved = localStorage.getItem('bsp_livePrimaryWidth');
    return saved ? parseInt(saved, 10) : 230;
  });

  const setPrimaryWidthPersisted = (next: number) => {
    setPrimaryWidth(next);
    localStorage.setItem('bsp_livePrimaryWidth', String(next));
  };

  /** Loads the chosen on-device recogniser now; resolves when it is in memory.
   *  Parakeet is a second runtime, so the engine name travels with the ask. */
  const chosenEngineRef = useRef<'onnx' | 'parakeet'>('onnx');
  const warmLocalModel = useCallback(
    () => window.BSP?.ai?.warmup({ engine: chosenEngineRef.current }).catch(() => null) ?? Promise.resolve(null),
    [],
  );

  const [audioDsp, setAudioDsp] = useState<AudioDspOptions>(() => {
    try {
      const saved = localStorage.getItem('bsp_audio_dsp');
      return saved ? JSON.parse(saved) : { echoCancellation: false, noiseSuppression: false, autoGainControl: false, digitalGain: 1.0 };
    } catch {
      return { echoCancellation: false, noiseSuppression: false, autoGainControl: false, digitalGain: 1.0 };
    }
  });
  const [dspPopoverOpen, setDspPopoverOpen] = useState(false);
  const fxBtnRef = useRef<HTMLButtonElement>(null);

  const isDspActive = Boolean(
    audioDsp.echoCancellation ||
    audioDsp.noiseSuppression ||
    audioDsp.autoGainControl ||
    (typeof audioDsp.digitalGain === 'number' && Math.abs(audioDsp.digitalGain - 1.0) > 0.05)
  );

  const captureRef = useRef<AudioCaptureHandle | null>(null);
  const candidateStabilityRef = useRef<{
    ref: string;
    count: number;
    firstSeen: number;
    retainedHit: BibleSearchResult | null;
    retainedSuggestions: BibleSearchResult[];
    retainedDetections: VerseDetection[];
    retainedAt: number;
  }>({
    ref: '',
    count: 0,
    firstSeen: 0,
    retainedHit: null,
    retainedSuggestions: [],
    retainedDetections: [],
    retainedAt: 0,
  });
  const finalTranscriptRef = useRef('');
  const interimTranscriptRef = useRef('');
  const detectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const detectSequenceRef = useRef(0);
  const lastDetectionTextRef = useRef('');
  const lastProjectedRef = useRef({ key: '', at: 0 });
  const lastSyncedRef = useRef({ key: '', at: 0 });
  /* A ref, not state: this is read inside the transcription loop, which must
     not be re-created — and re-rendering the panel every time Settings is
     touched would restart the recogniser mid-service. */
  const sermonLanguageRef = useRef<string>('auto');
  const startLiveRef = useRef<(dspOverride?: AudioDspOptions) => Promise<void>>(() => Promise.resolve());
  const stopLiveRef = useRef<() => void>(() => {});
  /* Play now waits for the speech model, so a second click while that wait runs
     must not open a second microphone. */
  const startingRef = useRef(false);
  /* The pump and the gate are built once, outside the render, and reach the
     component's own functions through refs: they outlive every render and must
     not be re-created on one. */
  const handleTranscriptRef = useRef<(text: string, isFinal: boolean) => void>(() => {});
  const detectFromTextRef = useRef<(text: string, isFinal: boolean) => Promise<void>>(async () => {});
  const pumpRef = useRef<ReturnType<typeof createLiveAudioPump> | null>(null);
  if (!pumpRef.current) {
    pumpRef.current = createLiveAudioPump({
      sampleRate: STT_SAMPLE_RATE,
      chunkSeconds: LOCAL_CHUNK_SECONDS,
      run: async (audio) => {
        try {
          const result = await window.BSP?.ai?.transcribe({
            audioData: audio,
            language: sermonLanguageRef.current,
          });
          /* A pass with no words changes nothing: the verse on screen is the
             last one that was heard, and a silent two seconds must not blank
             it. See services/live-pass.ts. */
          const outcome = passOutcome(result);
          if (outcome.kind === 'text') handleTranscriptRef.current(outcome.text, true);
          else if (outcome.kind === 'fault') reportFault(outcome.error);
        } catch (err) {
          reportFault(err instanceof Error ? err.message : String(err));
        }
      },
    });
  }
  const detectionGateRef = useRef<ReturnType<typeof createDetectionGate> | null>(null);
  if (!detectionGateRef.current) {
    detectionGateRef.current = createDetectionGate({
      run: (text, isFinal) => detectFromTextRef.current(text, isFinal),
    });
  }

  /* The age on each Close Match row moves on its own, and only while there is
     a row to show it on. */
  useEffect(() => {
    if (!closeMatches.length) return undefined;
    const id = setInterval(() => setClockMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [closeMatches.length]);

  useEffect(() => {
    refreshInputs();
    window.BSP?.bible?.getVersions().then(setVersions).catch(() => {});

    const applySettings = (settingsData: any) => {
      if (!settingsData) return;
      const isKeySet = Boolean(settingsData.deepgramApiKeySet);
      setKeyConfigured(isKeySet);
      const chosenEngine = settingsData.sttEngine
        ? (settingsData.sttEngine === 'deepgram' ? 'deepgram' : 'local')
        : (isKeySet ? 'deepgram' : 'local');
      setEngine(chosenEngine);
      engineRef.current = chosenEngine;
      if (settingsData.sermonLanguage) sermonLanguageRef.current = settingsData.sermonLanguage;
      if (isKeySet || chosenEngine === 'local') {
        setNotice((prev) => (prev.text.includes('API key') || prev.text.includes('Deepgram') ? { text: '', tone: 'info' } : prev));
      }
    };

    const refreshSettings = () => {
      window.BSP?.settings?.get().then((res) => {
        if (res?.ok && res.settings) applySettings(res.settings);
      }).catch(() => {});
    };
    refreshSettings();

    const offSettings = window.BSP?.settings?.onUpdated?.((updated) => {
      applySettings(updated);
    });

    const onSettingsCustomEvent = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail) applySettings(detail);
      else refreshSettings();
    };

    window.BSP?.stt?.status().then(setSttStatus).catch(() => {});

    const off = window.BSP?.stt?.onEvent((event) => {
      if (event.type === 'state') {
        setSttStatus(event.status);
        if (event.state === 'stalled' || event.state === 'error') {
          reportFault(event.status.lastError || event.detail);
          teardownCapture();
          setLive({ isActive: false });
        }
      } else if (event.type === 'transcript') {
        handleTranscript(event.text, event.isFinal);
      } else if (event.type === 'error') {
        reportFault(event.error);
      }
    });

    const startFromTranscriptPanel = () => {
      const sync = useAppStore.getState().syncTranscriptWithLive;
      if (sync) {
        if (!useAppStore.getState().liveScripture.isActive) startLiveRef.current();
      } else {
        if (!captureRef.current) startLiveRef.current();
      }
    };
    const stopFromTranscriptPanel = () => {
      const sync = useAppStore.getState().syncTranscriptWithLive;
      if (sync) {
        stopLiveRef.current();
      } else {
        if (!useAppStore.getState().liveScripture.isActive) {
          stopLiveRef.current();
        }
      }
      setTranscription({ isActive: false, text: '', interimText: '' });
    };
    window.addEventListener('bsp:live-transcription-start', startFromTranscriptPanel);
    window.addEventListener('bsp:live-transcription-stop', stopFromTranscriptPanel);
    window.addEventListener('bsp:settings-updated', onSettingsCustomEvent);
    window.addEventListener('focus', refreshSettings);

    return () => {
      off?.();
      offSettings?.();
      window.removeEventListener('bsp:live-transcription-start', startFromTranscriptPanel);
      window.removeEventListener('bsp:live-transcription-stop', stopFromTranscriptPanel);
      window.removeEventListener('bsp:settings-updated', onSettingsCustomEvent);
      window.removeEventListener('focus', refreshSettings);
      /* A closed dock must not keep listening. Closing the panel — or popping
         it out, which closes it here — used to leave the microphone, the audio
         pump and the pending detection running from an instance nobody can
         see, and it went on projecting verses. Only the instance that opened
         the microphone speaks for the session, so only it reports the stop. */
      const ownedCapture = Boolean(captureRef.current);
      teardownCapture();
      if (detectTimerRef.current) {
        clearTimeout(detectTimerRef.current);
        detectTimerRef.current = null;
      }
      if (ownedCapture) setLive({ isActive: false });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Opening the panel opens the speech model.
   *
   * Play used to start the microphone and the model load together, so the first
   * pass was a pass that carried a load: it could not answer inside the audio it
   * was given, and the opening seconds of speech were what the bounded pump
   * dropped to stay bounded. A load that happens here is a load that is over
   * before anyone speaks. */
  const localModelOnDisk = Boolean(speech.models.find((model) => model.key === speech.activeKey)?.downloaded);
  chosenEngineRef.current = speech.status?.activeEngine === 'parakeet' ? 'parakeet' : 'onnx';
  useEffect(() => {
    /* Only a model already on disk. Fetching 145 MB — or Parakeet's 640 MB — is
       the operator's call, and Play still starts that when they ask for it. */
    if (engine !== 'local' || !localModelOnDisk) return;
    warmLocalModel();
  }, [engine, localModelOnDisk, warmLocalModel]);

  async function refreshInputs() {
    /* The device labels need one open capture to be readable, and that capture
       was never released: every mount of this dock held a live microphone on
       until the window closed, with the recording indicator lit. */
    let probe: MediaStream | null = null;
    try {
      probe = (await navigator.mediaDevices?.getUserMedia({ audio: true })) || null;
      const all = await navigator.mediaDevices.enumerateDevices();
      const inputs = all
        .filter((device) => device.kind === 'audioinput')
        .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `Microphone ${index + 1}` }));
      setDevices(inputs);
      useAppStore.getState().setAudioInputDevices(inputs);
      if (!live.selectedInputId && inputs[0]) setLive({ selectedInputId: inputs[0].deviceId });
    } catch {
      setDevices([]);
      reportFault('Microphone access was denied. Grant it in System Settings → Privacy → Microphone.');
    } finally {
      probe?.getTracks().forEach((track) => track.stop());
    }
  }

  /**
   * Deepgram streams interim results that revise themselves, so only finals are
   * appended to the running transcript; interims are shown but not accumulated.
   */
  function handleTranscript(text: string, isFinal: boolean) {
    if (isFinal) {
      const appended = `${finalTranscriptRef.current} ${text}`.trim();
      // A service runs for hours; keep the tail rather than growing forever.
      finalTranscriptRef.current = appended.length > TRANSCRIPT_MAX_CHARS
        ? appended.slice(appended.length - TRANSCRIPT_MAX_CHARS).replace(/^\S*\s/, '')
        : appended;
      interimTranscriptRef.current = '';
    } else {
      interimTranscriptRef.current = text;
    }
    const combined = `${finalTranscriptRef.current} ${interimTranscriptRef.current}`.trim();
    setLive({ transcript: combined });
    // Sent apart so the panel can hold settled text still and only redraw the
    // tail the engine is still revising.
    if (useAppStore.getState().syncTranscriptWithLive || useAppStore.getState().transcription.isActive) {
      setTranscription({
        isActive: true,
        text: finalTranscriptRef.current,
        interimText: interimTranscriptRef.current,
      });
    }
    // Feed the active recent utterance with rolling window across chunk boundaries
    const activeUtterance = isFinal
      ? `${finalTranscriptRef.current.split(/\s+/).slice(-14).join(' ')} ${text}`.trim()
      : `${finalTranscriptRef.current.split(/\s+/).slice(-6).join(' ')} ${interimTranscriptRef.current}`.trim();
    scheduleDetection(activeUtterance, isFinal);
  }
  handleTranscriptRef.current = handleTranscript;

  function scheduleDetection(activeText: string, isFinal: boolean) {
    if (detectTimerRef.current) clearTimeout(detectTimerRef.current);
    const cleaned = activeText.trim();
    if (!cleaned) return;
    const words = cleaned.split(/\s+/).filter(Boolean);
    const rollingText = words.slice(-DETECT_WINDOW_WORDS).join(' ');
    if (!rollingText || (!isFinal && rollingText.split(/\s+/).length < 2)) return;
    // Direct references in interim streams are evaluated with minimal delay (60ms)
    detectTimerRef.current = setTimeout(
      () => detectionGateRef.current?.request(rollingText, isFinal),
      isFinal ? 0 : DETECT_DEBOUNCE_MS,
    );
  }

  async function detectFromText(text: string, isFinal: boolean) {
    const cleaned = text.trim();
    if (!cleaned) return;
    const transcriptKey = `${isFinal ? 'final' : 'interim'}|${cleaned}`;
    if (transcriptKey === lastDetectionTextRef.current) return;
    const sequence = ++detectSequenceRef.current;
    const detectionStartedAt = performance.now();
    const prefsBeforeDetection = useAppStore.getState().liveScripture;

    // 1. Spoken verse navigation commands ("next verse", "previous verse", "first verse", "last verse")
    const navCmd = isFinal ? detectNavigationCommand(cleaned) : null;
    if (navCmd) {
      lastDetectionTextRef.current = transcriptKey;
      await handleNavigationCommand(navCmd);
      reportInfo(
        navCmd === 'next' ? 'Navigated to next verse.' :
        navCmd === 'prev' ? 'Navigated to previous verse.' :
        navCmd === 'first' ? 'Navigated to first verse of chapter.' : 'Navigated to last verse of chapter.'
      );
      return;
    }

    const versionRequest = isFinal ? detectVersionRequest(cleaned, versions) : null;
    const effectiveVersion = (version === 'follow_bible' || !version)
      ? (currentBibleVersion?.id || currentBibleVersion?.abbreviation || 'KJV')
      : version;
    let detectionVersion = effectiveVersion;
    if (versionRequest) {
      if (prefsBeforeDetection.autoVersionSwitch) {
        detectionVersion = versionRequest.versionId;
        await handleVersionChange(detectionVersion);
        reportInfo(`Bible version switched to ${versionRequest.label}.`);
      } else {
        setLive({ requestedVersion: versionRequest.versionId });
        reportInfo(`${versionRequest.label} was requested. Enable Auto version switch or click Switch Version.`);
      }
    }

    const allowedModes: Array<'direct' | 'contextual' | 'verbatim' | 'semantic'> = ['direct', 'contextual', 'verbatim'];
    if (prefsBeforeDetection.allowParaphrase !== false) {
      allowedModes.push('semantic');
    }

    const result = await window.BSP?.verse?.detect({
      text: cleaned,
      options: {
        versionId: detectionVersion,
        modes: allowedModes,
        limit: 6,
        minConfidence: isFinal ? 0.35 : 0.45,
        isFinal,
      },
    }).catch(() => null);
    if (sequence !== detectSequenceRef.current) return;
    const detections = result?.detections || [];
    const suggestions: BibleSearchResult[] = detections.map((d) => ({
      reference: d.displayRef,
      text: d.text,
      book: d.book,
      chapter: d.chapter,
      verse: d.verseStart,
      version: detectionVersion,
    }));
    
    let effectiveDetections = detections;
    let effectiveSuggestions = suggestions;
    let topHit = effectiveSuggestions[0] || null;
    const topDetection = effectiveDetections[0] || null;
    const now = Date.now();

    if (topHit && topDetection) {
      const modeClass = classifyProjectionMode(topDetection.mode);
      const isStrongDirect = modeClass === 'direct' && topDetection.confidence >= 0.85;

      if (isStrongDirect) {
        // Direct spoken citations lock in immediately and reset decay
        candidateStabilityRef.current = {
          ref: topHit.reference,
          count: 1,
          firstSeen: now,
          retainedHit: topHit,
          retainedSuggestions: effectiveSuggestions,
          retainedDetections: effectiveDetections,
          retainedAt: now,
        };
      } else if (modeClass === 'semantic') {
        const refKey = topHit.reference;
        if (candidateStabilityRef.current.ref === refKey) {
          candidateStabilityRef.current.count += 1;
        } else {
          // If a new loose semantic candidate arrives with low-to-moderate confidence,
          // don't immediately thrash the previously retained stable hit if it's fresh (within 3500ms)
          if (
            topDetection.confidence < 0.72 &&
            candidateStabilityRef.current.retainedHit &&
            now - candidateStabilityRef.current.retainedAt < 3500
          ) {
            topHit = candidateStabilityRef.current.retainedHit;
            effectiveSuggestions = candidateStabilityRef.current.retainedSuggestions;
            effectiveDetections = candidateStabilityRef.current.retainedDetections;
          } else {
            candidateStabilityRef.current = {
              ref: refKey,
              count: 1,
              firstSeen: now,
              retainedHit: topHit,
              retainedSuggestions: effectiveSuggestions,
              retainedDetections: effectiveDetections,
              retainedAt: now,
            };
          }
        }
      } else {
        // Verbatim or contextual
        if (topDetection.confidence >= 0.65) {
          candidateStabilityRef.current = {
            ref: topHit.reference,
            count: 1,
            firstSeen: now,
            retainedHit: topHit,
            retainedSuggestions: effectiveSuggestions,
            retainedDetections: effectiveDetections,
            retainedAt: now,
          };
        }
      }
    } else {
      // No immediate candidate found in this small chunk/breath pause or after a version command.
      // Hold previously retained match for 3500ms (or refresh timestamp on version request) so results do NOT flicker or disappear!
      if (
        candidateStabilityRef.current.retainedHit &&
        (now - candidateStabilityRef.current.retainedAt < 3500 || Boolean(versionRequest))
      ) {
        topHit = candidateStabilityRef.current.retainedHit;
        effectiveSuggestions = candidateStabilityRef.current.retainedSuggestions;
        effectiveDetections = candidateStabilityRef.current.retainedDetections;
        candidateStabilityRef.current.retainedAt = now;
      }
    }

    lastDetectionTextRef.current = transcriptKey;
    setDetectionLatencyMs(Math.max(0, Math.round(performance.now() - detectionStartedAt)));

    /* A new best match takes the slot, so the verse that just lost it moves
       into Close Match with the score it held and the time it was there. The
       same verse again is not a replacement, and a window with no detection
       leaves the slot — and so the list — exactly as it was. */
    const handoff = handoffOnReplacement(lastBestSlotRef.current, topHit?.reference ?? null);
    if (handoff) setCloseMatches((prev) => rememberCloseMatch(prev, handoff));
    if (topHit) {
      lastBestSlotRef.current = {
        reference: topHit.reference,
        book: topHit.book,
        chapter: topHit.chapter,
        verse: topHit.verse,
        text: topHit.text,
        version: topHit.version,
        score: effectiveDetections[0]?.confidence ?? null,
        mode: String(effectiveDetections[0]?.mode ?? '') || null,
        at: now,
      };
    }

    setLive({
      bestHit: topHit,
      suggestions: effectiveSuggestions,
      detections: effectiveDetections,
      detectionsAreFinal: isFinal,
    });
    if (useAppStore.getState().syncTranscriptWithLive) {
      setTranscription({ isActive: true, confidence: effectiveDetections[0]?.confidence ?? (topHit ? 0.65 : 0.45) });
    }

    // Live Word Study / Lexicon term detection
    window.BSP?.lexicon?.detect(cleaned).then((match) => {
      if (match) setActiveWordStudy(match);
    }).catch(() => {});

    // Auto-projection guard:
    // Direct spoken citations trigger instantly; verbatim quotes trigger on confidence;
    // Semantic paraphrases are NEVER auto-projected to live screens without explicit operator click.
    if (topHit && effectiveDetections[0]) {
      const mode = String(effectiveDetections[0]?.mode || '');
      const prefs = useAppStore.getState().liveScripture;
      const matchClass = classifyProjectionMode(mode);
      const shouldProject = (matchClass === 'direct' && prefs.autoProject && effectiveDetections[0].confidence >= 0.90) ||
                            (matchClass === 'quoted' && prefs.autoProjectQuoted && isFinal && effectiveDetections[0].confidence >= 0.85);

      /* Bible-dock focus stays the operator's call unless they opt in: with this
         off, a paraphrase or a quoted match leaves the dock on the verse already
         in focus, and only a spoken reference moves it. The display is untouched
         — autoProject / autoProjectQuoted above still govern that. */
      const followBible = prefs.bibleFollowsDetection === true || matchClass === 'direct';

      const key = `${detectionVersion}|${topHit.reference}`;
      if (shouldProject && (lastProjectedRef.current.key !== key || now - lastProjectedRef.current.at > 3500)) {
        lastProjectedRef.current = { key, at: now };
        sendHit(topHit, { goLive: true, confidence: effectiveDetections[0].confidence, sourceMode: mode, followBible });
      } else if (followBible && effectiveDetections[0].confidence >= 0.80) {
        syncToBiblePanel(topHit, false);
      }
    }
  }

  detectFromTextRef.current = detectFromText;

  function teardownCapture() {
    captureRef.current?.stop();
    captureRef.current = null;
    pumpRef.current?.reset();
    setLive({
      meter: {
        level: 0,
        peak: 0,
        levelL: 0,
        levelR: 0,
        peakL: 0,
        peakR: 0,
        isMonitoring: false,
      },
    });
  }

  /** Play. Guarded, because it waits for the model before the microphone opens. */
  async function startLive(dspOverride?: AudioDspOptions) {
    if (startingRef.current) return;
    startingRef.current = true;
    try {
      await startLiveBody(dspOverride);
    } finally {
      startingRef.current = false;
    }
  }

  async function startLiveBody(dspOverride?: AudioDspOptions) {
    try {
      const res = await window.BSP?.settings?.get().catch(() => null);
      if (res?.ok && res.settings) {
        if (res.settings.sermonLanguage) {
          sermonLanguageRef.current = res.settings.sermonLanguage;
        }
        if (res.settings.sttEngine) {
          const currentEng = res.settings.sttEngine === 'deepgram' ? 'deepgram' : 'local';
          engineRef.current = currentEng;
          setEngine(currentEng);
        }
      }
    } catch {}

    const currentEngine = engineRef.current;
    setNotice({ text: '', tone: 'info' });
    finalTranscriptRef.current = '';
    interimTranscriptRef.current = '';
    lastDetectionTextRef.current = '';
    detectSequenceRef.current += 1;
    candidateStabilityRef.current = {
      ref: '',
      count: 0,
      firstSeen: 0,
      retainedHit: null,
      retainedSuggestions: [],
      retainedDetections: [],
      retainedAt: 0,
    };
    if (detectTimerRef.current) clearTimeout(detectTimerRef.current);
    detectTimerRef.current = null;
    /* A new session starts with no ranked detections: the card's numbers belong
       to the words just heard, and the previous session's are not those. */
    setLive({ detections: [], detectionsAreFinal: false });

    if (currentEngine === 'deepgram') {
      const started = await window.BSP?.stt?.start({});
      if (!started?.ok) {
        reportFault(started?.error || 'Could not connect to Deepgram — check your API key in Settings.');
        setSttStatus(started?.status || null);
        return;
      }
      setSttStatus(started.status);
    } else {
      /* The microphone opens only once the recogniser is in memory. A pass that
         has to load the model first cannot answer inside the audio it is given,
         and the speech of the opening seconds is the thing lost when it tries. */
      const status = await window.BSP?.ai?.status?.().catch(() => null);
      const running = status?.activeEngine === 'parakeet' ? 'parakeet' : 'onnx';
      const ready = Boolean(status?.engines?.[running]?.ready);
      if (!ready) reportInfo('Loading the speech model — Live Scripture starts as soon as it is ready.');
      const warmed = await warmLocalModel();
      if (!ready) setNotice({ text: '', tone: 'info' });
      if (warmed && warmed.ok === false) {
        reportFault(warmed.error || 'The speech model could not be loaded.');
        return;
      }
    }

    try {
      const activeDsp = dspOverride || audioDsp;
      captureRef.current = await startAudioCapture({
        deviceId: live.selectedInputId || undefined,
        dsp: activeDsp,
        onLevel: (levels) => {
          const prev = useAppStore.getState().liveScripture.meter;
          const peak = Math.max(levels.level, (prev.peak || 0) * 0.94);
          const peakL = Math.max(levels.levelL, (prev.peakL ?? prev.peak ?? 0) * 0.94);
          const peakR = Math.max(levels.levelR, (prev.peakR ?? prev.peak ?? 0) * 0.94);
          setLive({
            meter: {
              level: levels.level,
              peak,
              levelL: levels.levelL,
              levelR: levels.levelR,
              peakL,
              peakR,
              isVoiceActive: levels.isVoiceActive,
              gateGain: levels.gateGain,
              isMonitoring: true,
            },
          });
        },
        onAudio: (frames) => {
          if (engineRef.current === 'deepgram') {
            window.BSP?.stt?.sendAudio(toPcm16Buffer(frames));
          } else {
            pumpRef.current?.push(frames);
          }
        },
        onError: (err) => reportFault(err.message),
      });
      setLive({ isActive: true, provider: currentEngine });
      const provider = useAppStore.getState().aiProviders.find((entry) => entry.type === (currentEngine === 'deepgram' ? 'deepgram' : 'local')) || null;
      if (useAppStore.getState().syncTranscriptWithLive) {
        setTranscription({ isActive: true, provider });
      }
    } catch (err) {
      reportFault(err instanceof Error ? err.message : 'Could not open the microphone');
      if (engineRef.current === 'deepgram') window.BSP?.stt?.stop();
    }
  }

  const handleDspChange = (next: AudioDspOptions) => {
    setAudioDsp(next);
    try {
      localStorage.setItem('bsp_audio_dsp', JSON.stringify(next));
    } catch {}

    if (captureRef.current) {
      if (next.digitalGain !== undefined) {
        captureRef.current.setGain(next.digitalGain);
      }
      if (next.isHeadphoneMonitoring !== undefined || next.monitorVolume !== undefined) {
        captureRef.current.setMonitor(Boolean(next.isHeadphoneMonitoring), next.monitorVolume ?? 1.0);
      }
      // Apply browser/hardware and Web Audio DSP updates live in-place
      captureRef.current.updateDspConstraints(next);
    }
  };

  const handleToggleMonitor = () => {
    const nextState = !audioDsp.isHeadphoneMonitoring;
    handleDspChange({ ...audioDsp, isHeadphoneMonitoring: nextState });
  };

  function stopLive() {
    teardownCapture();
    if (engineRef.current === 'deepgram') {
      window.BSP?.stt?.stop()
        .then(() => window.BSP?.stt?.status().then(setSttStatus))
        .catch(() => {});
    }
    setLive({ isActive: false });
    if (useAppStore.getState().syncTranscriptWithLive) {
      setTranscription({ isActive: false });
    }
  }

  startLiveRef.current = startLive;
  stopLiveRef.current = stopLive;

  function sendHit(hit: BibleSearchResult, options: { goLive?: boolean; confidence?: number; sourceMode?: string; followBible?: boolean } = {}) {
    const scene: Scene = {
      id: `live-${Date.now()}`,
      name: `Live ${hit.reference}`,
      type: live.detectionMode === 'song' ? 'song' : 'bible',
      content: {
        text: hit.text,
        reference: `${hit.reference} (${hit.version})`,
        version: hit.version,
      },
      /* No background on purpose.
       *
       * A scene's own background beats the theme's — that is the rule the
       * output renderer works to, and it is the right one: an operator who
       * puts a picture behind a verse means it. But this scene named a flat
       * near-black nobody chose, on every verse the detector fired, so the
       * theme's ground never got a look in and Live sent black to the screen
       * while the Bible panel sent the same verse on the theme.
       *
       * The Bible panel's scenes carry no background either. Detection is a
       * different way to reach a verse, not a different way to dress one. */
      transition: { type: 'fade', duration: 0.15 },
    };
    // Auto-project means Program/Audience, including in Studio mode. Without `direct`
    // the shared projector intentionally stages the scene in Preview only.
    projectScene(scene, { direct: options.goLive === true });
    /* A click, a spoken command or a version switch always takes the dock with
       it; an automatic detection only does when the operator opted in. */
    if (options.followBible !== false) syncToBiblePanel(hit, true);
    window.BSP?.session?.addEntry({
      type: 'verse', reference: hit.reference, book: hit.book, chapter: hit.chapter, verse: hit.verse,
      text: hit.text, version: hit.version, mode: options.sourceMode || live.detectionMode, source: 'detection',
      confidence: options.confidence ?? (live.bestHit === hit ? 0.9 : 0.6),
    }).catch(() => {});
  }

  function setDirectAutoProject(enabled: boolean) {
    setLive({ autoProject: enabled });
    const detection = rankedDetections[0];
    if (enabled && live.bestHit && detection && classifyProjectionMode(detection.mode) === 'direct') {
      sendHit(live.bestHit, { goLive: true, confidence: detection.confidence, sourceMode: detection.mode });
    }
  }

  function setBibleFollowsDetection(enabled: boolean) {
    setLive({ bibleFollowsDetection: enabled });
    if (!enabled) {
      reportInfo('Bible dock will stay put — click a detected verse to move it.');
      return;
    }
    if (live.bestHit) syncToBiblePanel(live.bestHit, true);
    reportInfo('Bible dock will now follow detected verses automatically.');
  }

  function setQuotedAutoProject(enabled: boolean) {
    setLive({ autoProjectQuoted: enabled });
    const detection = rankedDetections[0];
    if (enabled && live.bestHit && detection && classifyProjectionMode(detection.mode) === 'quoted') {
      sendHit(live.bestHit, { goLive: true, confidence: detection.confidence, sourceMode: detection.mode });
    }
  }

  function syncToBiblePanel(hit: { book?: string; chapter?: number; verse?: number; version?: string }, force = false) {
    if (!hit?.book || !hit?.chapter) return;
    const key = `${hit.version || ''}|${hit.book}|${hit.chapter}|${hit.verse || ''}`;
    const now = performance.now();
    if (!force && lastSyncedRef.current.key === key && now - lastSyncedRef.current.at < 3000) {
      return;
    }
    lastSyncedRef.current = { key, at: now };
    /* Through the shared request, so a dock in its own window still moves the
       panel — the event alone stops at the window boundary. */
    requestBibleSync({ book: hit.book, chapter: hit.chapter, verse: hit.verse, version: hit.version });
  }

  function extractVerses(res: unknown): Array<{ book: string; chapter: number; verse: number; text: string; version?: string; reference?: string }> {
    if (Array.isArray(res)) return res;
    if (res && typeof res === 'object' && Array.isArray((res as any).verses)) return (res as any).verses;
    return [];
  }

  async function handleVersionChange(targetVersionId: string) {
    if (!targetVersionId) return;
    setVersion(targetVersionId);
    setLive({ requestedVersion: null });

    const effectiveTargetVersion = (targetVersionId === 'follow_bible')
      ? (currentBibleVersion?.id || currentBibleVersion?.abbreviation || 'KJV')
      : targetVersionId;

    const currentHit = live.bestHit || candidateStabilityRef.current.retainedHit;
    if (!currentHit) return;

    try {
      const chapterRes = await window.BSP?.bible?.getChapter({
        versionId: effectiveTargetVersion,
        book: currentHit.book,
        chapter: currentHit.chapter,
      }).catch(() => null);

      const verses = extractVerses(chapterRes);
      const matchedVerse = verses.find((v) => Number(v.verse) === Number(currentHit.verse));
      const newText = matchedVerse?.text || currentHit.text;

      const updatedHit: BibleSearchResult = {
        ...currentHit,
        text: newText,
        version: effectiveTargetVersion,
      };

      setLive({ bestHit: updatedHit });
      candidateStabilityRef.current = {
        ...candidateStabilityRef.current,
        ref: updatedHit.reference,
        retainedHit: updatedHit,
        retainedAt: Date.now(),
      };

      const prevSuggestions = live.suggestions || [];
      if (prevSuggestions.length) {
        const updatedSuggestions = await Promise.all(
          prevSuggestions.map(async (sug) => {
            if (sug.book === currentHit.book && sug.chapter === currentHit.chapter) {
              const v = verses.find((x) => Number(x.verse) === Number(sug.verse));
              return { ...sug, text: v?.text || sug.text, version: effectiveTargetVersion };
            }
            const chRes = await window.BSP?.bible?.getChapter({
              versionId: effectiveTargetVersion,
              book: sug.book,
              chapter: sug.chapter,
            }).catch(() => null);
            const v = extractVerses(chRes).find((x) => Number(x.verse) === Number(sug.verse));
            return { ...sug, text: v?.text || sug.text, version: effectiveTargetVersion };
          })
        );
        setLive({ suggestions: updatedSuggestions });
        candidateStabilityRef.current.retainedSuggestions = updatedSuggestions;
      }

      // If active scene on program/audience display is a bible verse, re-project it with the updated version text
      const activeScene = useAppStore.getState().display.currentScene;
      if (activeScene && activeScene.type === 'bible') {
        sendHit(updatedHit, { goLive: true, confidence: 1.0, sourceMode: 'version-switch' });
      }
    } catch (err) {
      console.error('Failed to update verse for version switch:', err);
    }
  }

  async function handleNavigationCommand(command: 'next' | 'prev' | 'first' | 'last') {
    const currentHit = live.bestHit || candidateStabilityRef.current.retainedHit;
    if (!currentHit || !currentHit.book || !currentHit.chapter || !currentHit.verse) return;

    const currentVersion = version || currentHit.version || 'KJV';
    const book = currentHit.book;
    const chapter = Number(currentHit.chapter);
    const verse = Number(currentHit.verse);

    let targetBook = book;
    let targetChapter = chapter;
    let targetVerse = verse;

    try {
      const currentChapterRes = await window.BSP?.bible?.getChapter({
        versionId: currentVersion,
        book,
        chapter,
      }).catch(() => null);

      const verses = extractVerses(currentChapterRes);
      const maxVerse = verses.length || verse;

      if (command === 'first') {
        targetVerse = 1;
      } else if (command === 'last') {
        targetVerse = maxVerse;
      } else if (command === 'next') {
        if (verse < maxVerse) {
          targetVerse = verse + 1;
        } else {
          // Advance to chapter + 1
          const nextChapterRes = await window.BSP?.bible?.getChapter({
            versionId: currentVersion,
            book,
            chapter: chapter + 1,
          }).catch(() => null);
          const nextVerses = extractVerses(nextChapterRes);
          if (nextVerses.length > 0) {
            targetChapter = chapter + 1;
            targetVerse = 1;
          } else {
            // Advance to next canonical book
            const bookIdx = ALL_CANON_BOOKS.findIndex((b) => b.toLowerCase() === book.toLowerCase());
            if (bookIdx !== -1 && bookIdx < ALL_CANON_BOOKS.length - 1) {
              targetBook = ALL_CANON_BOOKS[bookIdx + 1];
              targetChapter = 1;
              targetVerse = 1;
            }
          }
        }
      } else if (command === 'prev') {
        if (verse > 1) {
          targetVerse = verse - 1;
        } else {
          // Go to chapter - 1
          if (chapter > 1) {
            const prevChapterRes = await window.BSP?.bible?.getChapter({
              versionId: currentVersion,
              book,
              chapter: chapter - 1,
            }).catch(() => null);
            const prevVerses = extractVerses(prevChapterRes);
            targetChapter = chapter - 1;
            targetVerse = prevVerses.length || 1;
          } else {
            // Go to previous canonical book
            const bookIdx = ALL_CANON_BOOKS.findIndex((b) => b.toLowerCase() === book.toLowerCase());
            if (bookIdx > 0) {
              targetBook = ALL_CANON_BOOKS[bookIdx - 1];
              const booksList = await window.BSP?.bible?.getBooks(currentVersion).catch(() => []);
              const targetBookMeta = (booksList as any[])?.find(
                (b: any) => b.name?.toLowerCase() === targetBook.toLowerCase()
              );
              targetChapter = targetBookMeta?.chapters || 1;
              const targetChapterRes = await window.BSP?.bible?.getChapter({
                versionId: currentVersion,
                book: targetBook,
                chapter: targetChapter,
              }).catch(() => null);
              const targetVerses = extractVerses(targetChapterRes);
              targetVerse = targetVerses.length || 1;
            }
          }
        }
      }

      // Fetch text for target (targetBook, targetChapter, targetVerse)
      const targetChapterRes = (targetBook === book && targetChapter === chapter)
        ? currentChapterRes
        : await window.BSP?.bible?.getChapter({
            versionId: currentVersion,
            book: targetBook,
            chapter: targetChapter,
          }).catch(() => null);

      const targetVerses = extractVerses(targetChapterRes);
      const matchedVerse = targetVerses.find((v) => Number(v.verse) === Number(targetVerse));
      const verseText = matchedVerse?.text || '';

      const newHit: BibleSearchResult = {
        reference: `${targetBook} ${targetChapter}:${targetVerse}`,
        text: verseText,
        book: targetBook,
        chapter: targetChapter,
        verse: targetVerse,
        version: currentVersion,
      };

      setLive({ bestHit: newHit, suggestions: [newHit] });
      candidateStabilityRef.current = {
        ref: newHit.reference,
        count: 1,
        firstSeen: Date.now(),
        retainedHit: newHit,
        retainedSuggestions: [newHit],
        retainedDetections: [],
        retainedAt: Date.now(),
      };

      // If active scene is bible or direct auto-project is enabled, project immediately
      const activeScene = useAppStore.getState().display.currentScene;
      const prefs = useAppStore.getState().liveScripture;
      if (prefs.autoProject || (activeScene && activeScene.type === 'bible')) {
        sendHit(newHit, { goLive: true, confidence: 1.0, sourceMode: 'spoken-navigation' });
      }
    } catch (err) {
      console.error('Failed to navigate verse:', err);
    }
  }

  function setAutoVersionSwitch(enabled: boolean) {
    setLive({ autoVersionSwitch: enabled });
    if (!enabled || !live.requestedVersion) return;
    const requested = versions.find((entry) => entry.id === live.requestedVersion);
    if (!requested) return;
    handleVersionChange(requested.id);
    reportInfo(`Bible version switched to ${requested.abbreviation}.`);
  }

  const [isConfigOpen, setIsConfigOpen] = useState(false);

  useEffect(() => {
    if (isConfigOpen) {
      refreshAiStatus();
    }
  }, [isConfigOpen, refreshAiStatus]);

  const isSongMode = live.detectionMode === 'song';
  /* The operator's pick wins; otherwise follow the detector's leader so the
     deck tracks the singing without a click. */
  const activeSongMatch = pickedSongId
    ? songMatches.find((m) => m.song.id === pickedSongId) || songMatches[0]
    : songMatches[0];
  const pickedSong = (pickedSongId ? songs.find((x) => x.id === pickedSongId) : null)
    || activeSongMatch?.song
    || null;

  /* Derived from the transcript rather than fired inside the STT callback, so
     flipping to Song mid-service ranks what has already been heard. */
  useEffect(() => {
    if (!isSongMode) {
      if (songMatches.length) setSongMatches([]);
      return;
    }
    setSongMatches(detectSongs(live.transcript || '', songs));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSongMode, live.transcript, songs]);

  const sttState = sttStatus?.state || 'idle';
  const statusColor = STATE_COLORS[sttState];
  const statusText = (() => {
    if (engine !== 'deepgram') return live.isActive ? t('live.listening') : t('live.idle');
    if (sttState === 'connecting') return t('live.connecting');
    if (sttState === 'reconnecting') return t('live.reconnecting');
    if (sttState === 'stalled') return t('live.stalled');
    if (sttState === 'live') return t('panel.live');
    if (sttState === 'error') return 'Error';
    return t('live.idle');
  })();
  const deepgramUnavailable = engine === 'deepgram' && !keyConfigured;

  /* Built once and rendered into whichever slot is active — the same element in
     both places, so scrolling and every control behave identically. */
  const toolbar = (
      <div className="blk blk--bar" style={styles.controlBar}>
        <SlidingSwitch
          value={live.detectionMode === 'song' ? 'song' : 'bible'}
          onChange={(val) => setLive({ detectionMode: val as 'bible' | 'song' })}
          options={[
            {
              value: 'bible',
              label: t('live.modeBible'),
              title: t('live.modeBibleHint'),
              icon: (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                  <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                </svg>
              ),
            },
            {
              value: 'song',
              label: t('live.modeSong'),
              title: t('live.modeSongHint'),
              icon: (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 18V5l12-2v13" />
                  <circle cx="6" cy="18" r="3" />
                  <circle cx="18" cy="16" r="3" />
                </svg>
              ),
            },
          ]}
        />

        {/* Play (▶) / Stop (■) Button */}
        {live.isActive ? (
          <button
            onClick={stopLive}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 30,
              padding: '0 12px',
              background: 'var(--tally-fault)',
              border: 'none',
              borderRadius: 6,
              color: '#ffffff',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              fontFamily: 'var(--font-ui)',
            }}
            title={t('live.stop')}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <rect x="5" y="5" width="14" height="14" rx="2" />
            </svg>
            <span>Stop</span>
          </button>
        ) : (
          <button
            onClick={() => startLive()}
            disabled={deepgramUnavailable}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 30,
              padding: '0 12px',
              background: 'var(--tally-preview)',
              border: 'none',
              borderRadius: 6,
              color: '#ffffff',
              fontSize: 12,
              fontWeight: 600,
              cursor: deepgramUnavailable ? 'not-allowed' : 'pointer',
              opacity: deepgramUnavailable ? 0.5 : 1,
              fontFamily: 'var(--font-ui)',
            }}
            title={deepgramUnavailable ? 'Add a Deepgram API key in Settings first' : t('live.start')}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="5 3 19 12 5 21 5 3" />
            </svg>
            <span>Play</span>
          </button>
        )}

        {/* Config Button */}
        <button
          onClick={() => setIsConfigOpen(true)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 30,
            padding: '0 12px',
            background: 'var(--chrome-control)',
            border: '1px solid var(--border-primary)',
            borderRadius: 6,
            color: 'var(--text-primary)',
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            fontFamily: 'var(--font-ui)',
            transition: 'all 0.15s ease',
            flexShrink: 0,
          }}
          title={t('live.settings')}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          <span>Config</span>
        </button>

        {/* Level and state read as one status cluster */}
        <div style={{ ...styles.statusCluster, position: 'relative' }}>
          <button
            ref={fxBtnRef}
            type="button"
            onClick={() => setDspPopoverOpen(!dspPopoverOpen)}
            style={{
              position: 'relative',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              height: 24,
              padding: '0 7px',
              background: (isDspActive || dspPopoverOpen) ? 'var(--accent-primary, #6366f1)' : 'var(--chrome-control)',
              border: '1px solid var(--border-primary)',
              borderRadius: 5,
              color: (isDspActive || dspPopoverOpen) ? '#ffffff' : 'var(--text-primary)',
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              fontFamily: 'var(--font-ui)',
              transition: 'all 0.15s ease',
              flexShrink: 0,
            }}
            title="Audio DSP, Noise Suppression & Preamp Gain settings"
          >
            <span>FX</span>
            {isDspActive && (
              <span
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: '50%',
                  background: '#4ade80',
                  boxShadow: '0 0 4px #4ade80',
                }}
              />
            )}
          </button>

          {/* Headphone Monitor Quick Toggle */}
          <button
            type="button"
            onClick={handleToggleMonitor}
            style={{
              position: 'relative',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: 24,
              padding: '0 6px',
              background: audioDsp.isHeadphoneMonitoring ? 'var(--tally-preview, #4ade80)' : 'var(--chrome-control)',
              border: '1px solid var(--border-primary)',
              borderRadius: 5,
              color: audioDsp.isHeadphoneMonitoring ? '#000000' : 'var(--text-primary)',
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              fontFamily: 'var(--font-ui)',
              transition: 'all 0.15s ease',
              flexShrink: 0,
            }}
            title={audioDsp.isHeadphoneMonitoring ? 'Headphone monitoring ACTIVE (Click to mute)' : 'Listen to mic input (Headphone Monitor)'}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
              <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
            </svg>
          </button>

          <AudioDspPopover
            isOpen={dspPopoverOpen}
            onClose={() => setDspPopoverOpen(false)}
            dsp={audioDsp}
            onChangeDsp={handleDspChange}
            anchorEl={fxBtnRef.current}
            meter={live.meter}
          />

          {/* Dual L & R Stereo VU Meter */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              gap: 2,
              width: 96,
              height: 16,
              padding: '2px 4px',
              background: 'var(--chrome-control)',
              border: '1px solid var(--border-primary)',
              borderRadius: 4,
              boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, 0.25)',
              flexShrink: 0,
            }}
            aria-label="Mic stereo meter"
            title={`Left: ${Math.round((live.meter.levelL ?? live.meter.level) * 100)}% | Right: ${Math.round((live.meter.levelR ?? live.meter.level) * 100)}%`}
          >
            {/* Left Channel */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 3, height: 4.5 }}>
              <span style={{ fontSize: 7.5, fontWeight: 700, color: 'var(--text-dim)', width: 6, lineHeight: 1, userSelect: 'none' }}>L</span>
              <div style={{ position: 'relative', flex: 1, height: '100%', background: 'var(--bg-elevated)', borderRadius: 2, overflow: 'hidden' }}>
                <div style={{ height: '100%', width: `${Math.round((live.meter.levelL ?? live.meter.level) * 100)}%`, background: 'linear-gradient(90deg, #22c55e 0%, #eab308 75%, #ef4444 100%)', borderRadius: 2, transition: 'width 80ms linear' }} />
                <div style={{ position: 'absolute', top: 0, left: `${Math.round((live.meter.peakL ?? live.meter.peak) * 100)}%`, width: 1.5, height: '100%', background: 'var(--text-primary)', transition: 'left 120ms ease-out' }} />
              </div>
            </div>

            {/* Right Channel */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 3, height: 4.5 }}>
              <span style={{ fontSize: 7.5, fontWeight: 700, color: 'var(--text-dim)', width: 6, lineHeight: 1, userSelect: 'none' }}>R</span>
              <div style={{ position: 'relative', flex: 1, height: '100%', background: 'var(--bg-elevated)', borderRadius: 2, overflow: 'hidden' }}>
                <div style={{ height: '100%', width: `${Math.round((live.meter.levelR ?? live.meter.level) * 100)}%`, background: 'linear-gradient(90deg, #22c55e 0%, #eab308 75%, #ef4444 100%)', borderRadius: 2, transition: 'width 80ms linear' }} />
                <div style={{ position: 'absolute', top: 0, left: `${Math.round((live.meter.peakR ?? live.meter.peak) * 100)}%`, width: 1.5, height: '100%', background: 'var(--text-primary)', transition: 'left 120ms ease-out' }} />
              </div>
            </div>
          </div>

          <span style={{ ...type.caption, color: statusColor, fontWeight: fontWeight.semibold, whiteSpace: 'nowrap' }}>
            ● {statusText}
          </span>

          <MoveBarButton
            position={barPosition}
            onMove={moveBar}
            label="Live Scripture"
            style={styles.moveBarBtn}
          />
        </div>
      </div>
  );

  return (
    <div className="blk-col" style={styles.root}>
      {barPosition === 'top' && toolbar}

      {deepgramUnavailable && (
        <div style={styles.noticeFault}>
          Deepgram needs an API key — add one under <strong>Settings → Transcription</strong>, or switch to Local.
        </div>
      )}
      {live.requestedVersion && !live.autoVersionSwitch && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '8px 14px',
            background: 'var(--bg-card)',
            border: '1px solid var(--accent-primary)',
            borderRadius: 6,
            margin: '6px 12px',
            fontSize: 12,
            color: 'var(--text-primary)',
          }}
        >
          <span>
            <strong>{versions.find((v) => v.id === live.requestedVersion)?.abbreviation || live.requestedVersion}</strong> translation requested.
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              onClick={() => handleVersionChange(live.requestedVersion!)}
              style={{
                padding: '4px 10px',
                background: 'var(--accent-primary)',
                border: 'none',
                borderRadius: 4,
                color: '#ffffff',
                fontWeight: 600,
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              Switch Version
            </button>
            <button
              onClick={() => setLive({ requestedVersion: null })}
              style={{
                padding: '4px 8px',
                background: 'transparent',
                border: '1px solid var(--border-primary)',
                borderRadius: 4,
                color: 'var(--text-dim)',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {notice.text && (
        <div style={notice.tone === 'fault' ? styles.noticeFault : styles.notice}>{notice.text}</div>
      )}

      {/* Professional Live Scripture Configuration Modal */}
      {isConfigOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.65)',
            backdropFilter: 'blur(6px)',
            zIndex: 99999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
          onClick={() => setIsConfigOpen(false)}
        >
          <div
            style={{
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-primary)',
              borderRadius: 12,
              width: '100%',
              maxWidth: 580,
              boxShadow: 'var(--shadow-lg)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              animation: 'scaleIn 0.15s ease-out',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div
              style={{
                padding: '16px 20px',
                borderBottom: '1px solid var(--border-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
                Live Scripture Config
              </div>
              <button
                onClick={() => setIsConfigOpen(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-dim)',
                  fontSize: 16,
                  cursor: 'pointer',
                  padding: 4,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 28,
                  height: 28,
                  borderRadius: 6,
                  transition: 'all 0.15s ease',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.color = 'var(--text-primary)';
                  e.currentTarget.style.background = 'var(--bg-hover)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.color = 'var(--text-dim)';
                  e.currentTarget.style.background = 'transparent';
                }}
                title="Close"
              >
                ✕
              </button>
            </div>

            {/* Modal Body with Parallel Horizontal Section Lines */}
            <div style={{ padding: '0 20px', display: 'flex', flexDirection: 'column' }}>
              {/* Row 1: Audio Input Microphone */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 0', borderBottom: '1px solid var(--border-primary)', gap: 16 }}>
                <div style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Audio Input Microphone</div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, lineHeight: 1.4 }}>
                    Hardware device used for speech transcription
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 1, minWidth: 0 }}>
                  <CustomDropdown
                    value={live.selectedInputId}
                    onChange={async (val) => {
                      setLive({ selectedInputId: val });
                      if (live.isActive && captureRef.current) {
                        await captureRef.current.switchDevice(val);
                      }
                    }}
                    options={
                      devices.length === 0
                        ? [{ value: '', label: t('live.noMic') }]
                        : devices.map((d) => ({ value: d.deviceId, label: d.label }))
                    }
                    buttonStyle={{ width: 220, minWidth: 0, maxWidth: '100%', justifyContent: 'space-between' }}
                    title={t('live.selectMic')}
                  />
                  <button
                    onClick={refreshInputs}
                    style={{
                      padding: '0 12px',
                      height: 34,
                      background: 'var(--chrome-control)',
                      border: '1px solid var(--border-primary)',
                      borderRadius: 6,
                      color: 'var(--text-primary)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      flexShrink: 0,
                      transition: 'all 0.15s ease',
                    }}
                    title={t('live.refreshInputs')}
                  >
                    Refresh
                  </button>
                </div>
              </div>

              {/* Row 2: AI Speech Model Engine */}
              {(() => {
                /* Every recogniser the app has a runtime for: the transformer
                   catalogue and Parakeet, which is a second runtime with its
                   own larger download. The list comes from the service, so an
                   engine that is implemented is an engine that is offered. */
                const localModels: LocalModelChoice[] = speech.models;

                const activeLocalModelKey = speech.activeKey;
                const currentLocalModel = localModels.find((m) => m.key === activeLocalModelKey) || localModels[0];
                const isLocalModelDownloaded = Boolean(currentLocalModel?.downloaded);

                const currentDropdownValue = engine === 'deepgram' ? 'deepgram' : `local:${activeLocalModelKey}`;

                const modelOptions: import('./CustomDropdown').DropdownOption<string>[] = [
                  {
                    value: 'deepgram',
                    label: 'Deepgram (Cloud Nova-2)',
                    sublabel: 'Sub-250ms streaming • Cloud API',
                    group: 'Cloud Model',
                    statusDot: keyConfigured ? 'green' : 'amber',
                  },
                  ...localModels.map((m) => ({
                    value: `local:${m.key}`,
                    label: `${m.label}${m.approxSize ? ` · ${m.approxSize}` : ''}`,
                    sublabel: `${m.downloaded ? 'On this computer' : 'Needs a download'}${m.languages ? ` · ${m.languages}` : ''}`,
                    group: 'On-device models (offline)',
                    statusDot: (m.downloaded ? 'green' : 'red') as 'green' | 'red',
                  })),
                ];

                return (
                  <div style={{ padding: '16px 0', borderBottom: '1px solid var(--border-primary)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                      <div style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>AI Speech Model Engine</div>
                        <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, lineHeight: 1.4 }}>
                          {engine === 'deepgram'
                            ? 'Cloud streaming via Deepgram Nova-2'
                            : `On-device (${currentLocalModel?.label || 'Moonshine'}) • offline${speech.loaded?.engine === 'parakeet' ? ` • ${speech.loaded.modelType} loaded` : ''}`}
                        </div>
                      </div>
                      <CustomDropdown
                        value={currentDropdownValue}
                        onChange={async (val) => {
                          if (val === 'deepgram') {
                            setEngine('deepgram');
                            engineRef.current = 'deepgram';
                            setLive({ provider: 'deepgram' });
                            await window.BSP?.settings?.set({ sttEngine: 'deepgram' }).catch(() => {});
                            await window.BSP?.ai?.setEngine?.('deepgram').catch(() => {});
                          } else if (val.startsWith('local:')) {
                            const modelKey = val.replace('local:', '');
                            const model = localModels.find((m) => m.key === modelKey);
                            setEngine('local');
                            engineRef.current = 'local';
                            setLive({ provider: 'local' });
                            /* Through the engine itself: Parakeet is a different
                               runtime, so saving its key as the transformer
                               model would have transcribed with the wrong one. */
                            if (model) await speech.selectModel(model);
                            await refreshAiStatus();
                          }
                          if (live.isActive) {
                            stopLive();
                            setTimeout(() => startLive(), 100);
                          }
                        }}
                        options={modelOptions}
                        buttonStyle={{ width: 260, minWidth: 0, maxWidth: '100%', justifyContent: 'space-between' }}
                        title="Select AI Speech Model Engine"
                      />
                    </div>

                    {/* The chosen model is not on this computer yet: say which
                        one, how big it is, and fetch it here — with progress
                        and a cancel — rather than sending the operator to
                        another screen mid-setup. */}
                    {engine === 'local' && (
                      <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {/* A pick that could not run is reported in the
                            service's own words, not swallowed. */}
                        {speech.fallback && (
                          <div style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--tally-fault)' }}>
                            {`Parakeet was chosen but could not run, so ${speech.loaded?.label || 'the default model'} answers instead: ${speech.fallback.reason}`}
                          </div>
                        )}
                        {!isLocalModelDownloaded && currentLocalModel && (
                          <div
                            style={{
                              padding: '10px 14px',
                              background: 'rgba(249, 115, 22, 0.12)',
                              border: '1px solid rgba(249, 115, 22, 0.35)',
                              borderRadius: 8,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 12,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#f97316" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                <polyline points="7 10 12 15 17 10" />
                                <line x1="12" y1="15" x2="12" y2="3" />
                              </svg>
                              <div style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.4 }}>
                                <strong>{currentLocalModel.label}</strong>
                                {` is not downloaded yet${currentLocalModel.approxSize ? ` (${currentLocalModel.approxSize} on disk)` : ''}.`}
                                {currentLocalModel.engine === 'parakeet' ? ' Downloaded once, then it runs offline.' : ''}
                              </div>
                            </div>
                            <button
                              onClick={() => { void speech.downloadModel(currentLocalModel); }}
                              disabled={Boolean(speech.busyKey)}
                              style={{
                                background: 'var(--accent, #FF5500)',
                                color: '#ffffff',
                                border: 'none',
                                borderRadius: 6,
                                padding: '6px 12px',
                                fontSize: 12,
                                fontWeight: 600,
                                cursor: speech.busyKey ? 'default' : 'pointer',
                                whiteSpace: 'nowrap',
                                flexShrink: 0,
                                opacity: speech.busyKey ? 0.6 : 1,
                                boxShadow: '0 2px 6px rgba(255, 85, 0, 0.3)',
                                transition: 'all 0.15s ease',
                              }}
                              title={`Download ${currentLocalModel.label}`}
                            >
                              {speech.busyKey ? 'Downloading…' : 'Download'}
                            </button>
                          </div>
                        )}
                        {speech.busyKey && currentLocalModel?.engine === 'parakeet' && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                            <div style={{ flex: 1, height: 4, background: 'var(--border-primary)', borderRadius: 2, overflow: 'hidden' }}>
                              <div style={{ width: `${speech.progressPct}%`, height: '100%', background: 'var(--accent, #FF5500)', transition: 'width 0.3s ease' }} />
                            </div>
                            <span style={{ fontSize: 11, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
                              {speech.download.phase === 'unpacking' ? 'Unpacking…' : `${speech.progressPct}% of ${Math.round((speech.download.total || 0) / (1024 * 1024))} MB`}
                            </span>
                            <button
                              onClick={() => { void speech.cancelDownload(); }}
                              style={{ background: 'transparent', color: 'var(--text-secondary)', border: '1px solid var(--border-primary)', borderRadius: 6, padding: '4px 10px', fontSize: 11, cursor: 'pointer' }}
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                        {speech.notice && (
                          <div style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--tally-fault)' }}>{speech.notice}</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Row 3: Bible Version */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 0', borderBottom: '1px solid var(--border-primary)', gap: 16 }}>
                <div style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Bible Version</div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, lineHeight: 1.4 }}>
                    Default Bible version for verse detection
                  </div>
                </div>
                <CustomDropdown
                  value={version}
                  onChange={(val) => {
                    handleVersionChange(val);
                  }}
                  options={[
                    {
                      value: 'follow_bible',
                      label: `Follow Bible (${currentBibleVersion?.abbreviation || 'KJV'})`,
                    },
                    ...(versions.length ? versions : [{ id: 'KJV', abbreviation: 'KJV', name: 'King James Version' }]).map((v) => ({
                      value: v.id,
                      label: `${v.abbreviation} - ${v.name}`,
                    })),
                  ]}
                  buttonStyle={{ width: 220, minWidth: 0, maxWidth: '100%', justifyContent: 'space-between' }}
                  title="Select Bible Version"
                />
              </div>

              {/* Row 4: Auto project direct references */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 0', borderBottom: '1px solid var(--border-primary)', gap: 16 }}>
                <div style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Auto project direct references</div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, lineHeight: 1.4 }}>
                    Automatically project scripture references when detected
                  </div>
                </div>
                <AppleToggle
                  checked={live.autoProject}
                  onChange={(val) => setDirectAutoProject(val)}
                />
              </div>

              {/* Row 5: Project quoted matches */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 0', borderBottom: '1px solid var(--border-primary)', gap: 16 }}>
                <div style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Project quoted matches</div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, lineHeight: 1.4 }}>
                    Project verbatim spoken matches in continuous speech
                  </div>
                </div>
                <AppleToggle
                  checked={live.autoProjectQuoted}
                  onChange={(val) => setQuotedAutoProject(val)}
                />
              </div>

              {/* Row 6: Auto-version switch */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 0', borderBottom: '1px solid var(--border-primary)', gap: 16 }}>
                <div style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Auto-version switch</div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, lineHeight: 1.4 }}>
                    Automatically switch Bible version when spoken in speech
                  </div>
                </div>
                <AppleToggle
                  checked={live.autoVersionSwitch}
                  onChange={(val) => setAutoVersionSwitch(val)}
                />
              </div>

              {/* Row 7: Paraphrase & Semantic Matching */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 0', borderBottom: '1px solid var(--border-primary)', gap: 16 }}>
                <div style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Paraphrase & Semantic Matching</div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, lineHeight: 1.4 }}>
                    Detect topical and semantic paraphrases when scriptures are not quoted verbatim
                  </div>
                </div>
                <AppleToggle
                  checked={live.allowParaphrase !== false}
                  onChange={(val) => {
                    setLive({ allowParaphrase: val });
                    reportInfo(val ? 'Paraphrase detection enabled.' : 'Paraphrase detection disabled (verbatim & citations only).');
                  }}
                />
              </div>

              {/* Row 8: Follow detections in the Bible dock */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 0', gap: 16 }}>
                <div style={{ flex: 1, minWidth: 0, paddingRight: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Follow detections in Bible dock</div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, lineHeight: 1.4 }}>
                    Move the Bible dock to each detected verse. Off keeps the dock where you put it — click a best or close match to jump there; spoken references still follow.
                  </div>
                </div>
                <AppleToggle
                  checked={live.bibleFollowsDetection === true}
                  onChange={(val) => setBibleFollowsDetection(val)}
                />
              </div>
            </div>

            {/* Modal Footer */}
            <div style={{ padding: '14px 20px', borderTop: '1px solid var(--border-primary)', background: 'var(--bg-primary)', display: 'flex', justifyContent: 'flex-end' }}>
              <button
                onClick={() => setIsConfigOpen(false)}
                style={{
                  padding: '7px 20px',
                  background: '#FF5500',
                  border: 'none',
                  borderRadius: 6,
                  color: '#ffffff',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                  boxShadow: '0 2px 8px rgba(255, 85, 0, 0.3)',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = '#FF7728'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = '#FF5500'; }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {isSongMode ? (
        <div className="blk-row" style={styles.matchDashboard}>
          {/* Left, where Bible shows Best Match: the ranked song candidates. */}
          <Block
            style={{ ...styles.primaryColumn, flex: `0 0 ${primaryWidth}px` }}
            title={t('live.candidateIndex')}
            tools={<span style={styles.countBadge}>{songMatches.length} matches</span>}
          >
            {songMatches.length === 0 ? (
              <div style={styles.emptyHint}>
                {songs.length === 0
                  ? 'No songs in the library yet. Import songs to match against.'
                  : live.isActive
                    ? 'Listening for lyrics…'
                    : 'Start listening to match what is being sung.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {songMatches.map((match) => {
                  const isPicked = pickedSong?.id === match.song.id;
                  return (
                    <button
                      key={match.song.id}
                      onClick={() => setPickedSongId(match.song.id)}
                      style={{
                        ...styles.songCandidate,
                        borderColor: isPicked ? 'var(--chrome-control-active)' : 'var(--border-primary)',
                        background: isPicked ? 'var(--chrome-control-active)' : 'var(--bg-surface)',
                      }}
                      title={`Show the lyrics for ${match.song.title}`}
                    >
                      <div style={styles.songCandidateHead}>
                        <span style={styles.songCandidateTitle}>{match.song.title}</span>
                        <span style={styles.songConfidence}>
                          <span style={styles.songConfidenceDot} />
                          {Math.round(match.confidence * 100)}%
                        </span>
                      </div>
                      <div style={styles.songCandidateMeta}>
                        {match.song.artist || 'Unknown Artist'}
                        {match.slideLabel ? ` · ${match.slideLabel}` : ''}
                      </div>
                      {match.excerpt && (
                        <div style={styles.songCandidateExcerpt}>“{match.excerpt}”</div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </Block>

          <PanelSplitter
            width={primaryWidth}
            onChange={setPrimaryWidthPersisted}
            min={220}
            max={620}
            title="Drag to resize the song panels"
          />

          {/* Right: the same deck the Songs panel uses, tools and all. */}
          <SongDeck
            song={pickedSong}
            title={t('live.lyrics')}
            targetText={activeSongMatch?.excerpt}
            onUpdateSong={(patch) => {
              if (pickedSong) useAppStore.getState().updateSong(pickedSong.id, patch);
            }}
            emptyLabel="Pick a song from the candidate index to project its lyrics."
          />
        </div>
      ) : (
        <div className="blk-row" style={styles.matchDashboard}>
          <Block
            style={{ ...styles.primaryColumn, flex: `0 0 ${primaryWidth}px` }}
            title={t('live.bestMatch')}
            tools={(
              <span style={detectionIsFinal ? styles.finalBadge : styles.trackingBadge}>
                {detectionIsFinal ? t('live.final') : t('live.tracking')}
              </span>
            )}
            bodyStyle={{ display: 'flex', flexDirection: 'column' }}
          >
            {(() => {
              const effectiveDisplayVersion = (version === 'follow_bible' || !version) ? (currentBibleVersion?.abbreviation || 'KJV') : version;
              return (
                <>
                  {live.bestHit ? (
                    <button style={styles.hit} onClick={() => sendHit(live.bestHit!, { goLive: true, confidence: rankedDetections[0]?.confidence, sourceMode: rankedDetections[0]?.mode })}>
                      <div style={styles.primaryReferenceRow}>
                        <strong style={styles.primaryReference}>{live.bestHit.reference}</strong>
                        <span style={styles.versionBadge}>{live.bestHit.version || effectiveDisplayVersion}</span>
                      </div>
                      <span style={styles.primaryText}>{live.bestHit.text}</span>
                    </button>
                  ) : <div style={styles.placeholder}>Top detected verse will appear here.</div>}
                </>
              );
            })()}
            {rankedDetections[0] && (
              <div style={styles.primaryMetrics}>
                <Metric label="Confidence" value={`${confidencePercent(rankedDetections[0].confidence)}%`} />
                <Metric label="Match tier" value={formatMatchMode(rankedDetections[0].mode)} />
                <Metric label="Words matched" value={rankedDetections[0].wordOverlap != null ? `${Math.round(rankedDetections[0].wordOverlap * 100)}%` : 'Direct'} />
                <Metric label="Search time" value={`${detectionLatencyMs} ms`} />
              </div>
            )}
            {activeWordStudy && (
              <WordStudyCard entry={activeWordStudy} onClose={() => setActiveWordStudy(null)} />
            )}
          </Block>

          <PanelSplitter
            width={primaryWidth}
            onChange={setPrimaryWidthPersisted}
            min={220}
            max={620}
            title="Drag to resize the match panels"
          />

          <Block
            title={t('live.candidateIndex')}
            style={styles.indexColumn}
            tools={<span style={styles.countBadge}>{Math.max(0, live.suggestions.length - 1)} matches</span>}
            bodyStyle={{ display: 'flex', flexDirection: 'column' }}
          >
            <CloseMatchHistory
              rows={closeMatches}
              now={clockMs}
              onPick={(row) => sendHit(
                { reference: row.reference, text: row.text, book: row.book, chapter: row.chapter, verse: row.verse, version: row.version },
                { goLive: true, confidence: row.score ?? undefined, sourceMode: row.mode ?? undefined },
              )}
            />
            {live.suggestions.length > 1 ? (
              <div style={styles.suggestions}>
                {live.suggestions.slice(1).map((hit, index) => {
                  const detection = rankedDetections[index + 1];
                  const confidence = detection?.confidence;
                  const effectiveDisplayVersion = (version === 'follow_bible' || !version) ? (currentBibleVersion?.abbreviation || 'KJV') : version;
                  return (
                    <button key={`${hit.reference}-${index}`} style={styles.suggestionCard} onClick={() => sendHit(hit, { goLive: true, confidence: detection?.confidence, sourceMode: detection?.mode })}>
                      <div style={styles.candidateTopRow}>
                        <span style={styles.rankBadge}>#{index + 2}</span>
                        <strong style={styles.suggestionReference}>{hit.reference}</strong>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto', flexShrink: 0 }}>
                          {confidence != null && <span style={styles.candidateConfidence}>{confidencePercent(confidence)}%</span>}
                          <span style={styles.abbrevBadge}>{formatMatchModeAbbrev(detection?.mode || 'search')}</span>
                          <span style={styles.candidateVersionBadge}>{hit.version || effectiveDisplayVersion}</span>
                        </div>
                      </div>
                      <span style={styles.suggestionText}>
                        {hit.text || detection?.text || 'Verse content is unavailable for this Bible version.'}
                      </span>
                      {confidence != null && (
                        <span style={styles.confidenceTrack}>
                          <span style={{ ...styles.confidenceFill, width: `${Math.max(4, Math.min(100, confidence * 100))}%` }} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : closeMatches.length === 0 ? (
              <div style={styles.placeholder}>Close matches will be indexed here as words arrive.</div>
            ) : null}
          </Block>
        </div>
      )}

      {barPosition === 'bottom' && toolbar}
    </div>
  );
}

function formatMatchMode(mode: string) {
  const labels: Record<string, string> = {
    direct: 'Direct reference',
    'direct-reference': 'Direct reference',
    'spoken-reference': 'Spoken reference',
    'phonetic-reference': 'Phonetic reference',
    'context-verse-reference': 'Chapter context',
    contextual: 'Context match',
    verbatim: 'Verbatim quote',
    'quoted-verse-exact': 'Exact quotation',
    'quoted-verse-interim': 'Prefix quotation',
    'quoted-verse-bm25': 'Word index',
    semantic: 'Semantic match',
    search: 'Text search',
  };
  return labels[mode] || mode.replace(/-/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatMatchModeAbbrev(mode: string) {
  const abbrevs: Record<string, string> = {
    direct: 'REF',
    'direct-reference': 'REF',
    'spoken-reference': 'REF',
    'phonetic-reference': 'REF',
    'context-verse-reference': 'CTX',
    contextual: 'CTX',
    verbatim: 'VQ',
    'quoted-verse-exact': 'VQ',
    'quoted-verse-interim': 'VQ',
    'quoted-verse-bm25': 'KM',
    semantic: 'SM',
    search: 'KM',
  };
  return abbrevs[mode] || 'MATCH';
}

function classifyProjectionMode(mode: string): 'direct' | 'quoted' | 'semantic' | 'none' {
  const normalized = String(mode || '').toLowerCase();
  if (
    normalized === 'direct' ||
    normalized === 'direct-reference' ||
    normalized === 'spoken-reference' ||
    normalized === 'phonetic-reference' ||
    normalized === 'context-verse-reference'
  ) return 'direct';
  if (normalized.includes('quoted') || normalized === 'verbatim') return 'quoted';
  if (normalized === 'semantic' || normalized.includes('paraphrase')) return 'semantic';
  return 'none';
}

const ALL_CANON_BOOKS = [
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

function detectNavigationCommand(transcript: string): 'next' | 'prev' | 'first' | 'last' | null {
  const normalized = transcript.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  // First verse command
  if (
    /\b(first verse|read the first verse|go to first verse|from the beginning|start from verse one|verse one of this chapter)\b/.test(normalized) ||
    normalized === 'first verse' ||
    normalized === 'verse one'
  ) {
    return 'first';
  }

  // Last verse command
  if (
    /\b(last verse|read the last verse|go to the last verse|to the end of the chapter|final verse|read to the end)\b/.test(normalized) ||
    normalized === 'last verse'
  ) {
    return 'last';
  }

  // Next verse command
  if (
    /\b(next verse|go to next verse|move to next verse|read next verse|the next verse|next one)\b/.test(normalized) ||
    normalized === 'next verse' ||
    normalized === 'next'
  ) {
    return 'next';
  }

  // Previous verse command
  if (
    /\b(previous verse|prev verse|go back a verse|prior verse|the previous verse|back to previous verse)\b/.test(normalized) ||
    normalized === 'previous verse' ||
    normalized === 'prev verse'
  ) {
    return 'prev';
  }

  return null;
}

function detectVersionRequest(
  transcript: string,
  availableVersions: Array<{ id: string; abbreviation: string; name: string }>,
) {
  const normalized = transcript.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const hasIntent = /\b(switch|change|set|use|show|give|give me|give us|let s have|lets have|can i have|can we have|read from|read in|read|turn to|open in|open to|put up|display|bring up)\b/.test(normalized);
  const hasContext = /\b(version|translation|bible|trans)\b/.test(normalized);
  if (!hasIntent && !hasContext) return null;

  const builtInAliases: Record<string, string[]> = {
    KJV: ['kjv', 'king james', 'king james version', 'king james bible'],
    NKJV: ['nkjv', 'new king james', 'new king james version'],
    NASB: ['nasb', 'new american standard', 'new american standard bible'],
    NLT: ['nlt', 'new living translation', 'new living'],
    NIV: ['niv', 'new international version', 'new international'],
    ESV: ['esv', 'english standard version', 'english standard'],
    ASV: ['asv', 'american standard version', 'american standard'],
    Darby: ['dby', 'darby', 'darby translation'],
    YLT: ['ylt', 'youngs literal', 'young s literal translation'],
    LSG: ['lsg', 'louis segond', 'segond'],
    OST: ['ost', 'ostervald'],
    RV1909: ['rvr', 'reina valera', 'rv1909', 'valera'],
  };
  const candidates = availableVersions.flatMap((entry) => {
    const aliases = new Set([
      entry.id.toLowerCase(),
      entry.abbreviation.toLowerCase(),
      entry.name.toLowerCase().replace(/\([^)]*\)/g, '').trim(),
      ...(builtInAliases[entry.id] || []),
    ]);
    return [...aliases].map((alias) => ({ entry, alias }));
  }).sort((a, b) => b.alias.length - a.alias.length);

  const match = candidates.find(({ alias }) => new RegExp(`(^|\\s)${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(normalized));
  return match ? { versionId: match.entry.id, label: match.entry.abbreviation } : null;
}

function confidencePercent(confidence: number) {
  return Math.max(0, Math.min(100, Math.round(Number(confidence || 0) * 100)));
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div style={styles.metric}>
      <span style={styles.metricLabel}>{label}</span>
      <strong style={styles.metricValue}>{value}</strong>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { height: '100%', minHeight: 0, overflow: 'hidden' },
  controlBar: { flexWrap: 'nowrap', minWidth: '100%' },
  moveBarBtn: { display: 'flex', alignItems: 'center', justifyContent: 'center', width: 30, height: 30, background: 'transparent', border: 'none', borderRadius: 6, color: 'var(--text-primary)', cursor: 'pointer', flexShrink: 0, padding: 0 },
  statusCluster: { display: 'flex', alignItems: 'center', gap: 10, marginLeft: 'auto', flexShrink: 0 },
  meter: { position: 'relative', flexShrink: 0, width: 96, height: 6, background: 'var(--chrome-control)', border: '1px solid var(--border-primary)', borderRadius: 999, overflow: 'hidden' },
  meterFill: { height: '100%', background: 'linear-gradient(90deg,var(--tally-preview),var(--tally-preview),var(--tally-fault))', borderRadius: 999, transition: 'width 90ms linear' },
  meterPeak: { position: 'absolute', top: 0, width: 2, height: '100%', background: 'var(--text-primary)', transition: 'left 140ms ease-out' },
  check: { display: 'flex', alignItems: 'center', gap: 6, ...type.caption, color: 'var(--text-secondary)' },
  emptyHint: { ...type.secondary, color: 'var(--text-dim)', textAlign: 'center', padding: 20 },
  songCandidate: {
    display: 'flex', flexDirection: 'column', gap: 3, width: '100%',
    padding: '9px 11px', borderRadius: 6, border: '1px solid var(--border-primary)',
    background: 'var(--bg-surface)', cursor: 'pointer', textAlign: 'left',
    fontFamily: 'var(--font-ui)', transition: 'all 0.15s ease',
  },
  songCandidateHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  songCandidateTitle: { ...type.secondary, fontWeight: fontWeight.semibold, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  songCandidateMeta: { ...type.caption, color: 'var(--text-dim)' },
  songCandidateExcerpt: { ...type.caption, color: 'var(--text-secondary)', fontStyle: 'italic', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  songConfidence: { display: 'inline-flex', alignItems: 'center', gap: 5, ...numeric, ...type.caption, color: 'var(--tally-preview)', fontWeight: fontWeight.semibold, flexShrink: 0 },
  songConfidenceDot: { width: 6, height: 6, borderRadius: '50%', background: 'var(--tally-preview)' },
  matchDashboard: { flex: '1 1 auto', minHeight: 0, overflow: 'hidden' },
  primaryColumn: { minWidth: 220 },
  indexColumn: { flex: '1 1 0%', minWidth: 220 },
  finalBadge: { padding: '3px 7px', borderRadius: 4, background: 'var(--green-dim)', color: 'var(--green)', border: '1px solid rgba(46,204,113,.25)', ...type.label, fontWeight: fontWeight.bold },
  trackingBadge: { padding: '3px 7px', borderRadius: 4, background: 'var(--blue-dim)', color: 'var(--blue)', border: '1px solid rgba(52,152,219,.25)', ...type.label, fontWeight: fontWeight.bold },
  countBadge: { padding: '3px 7px', borderRadius: 4, background: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border-primary)', ...type.caption, ...numeric, whiteSpace: 'nowrap' },
  hit: { width: '100%', border: '1px solid var(--border-accent)', background: 'var(--accent-dim)', color: 'var(--text-primary)', borderRadius: 6, padding: 14, textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 9, cursor: 'pointer', fontFamily: 'var(--font-ui)' },
  primaryReferenceRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  primaryReference: { color: 'var(--accent-light)', ...type.title },
  versionBadge: { ...type.caption, color: 'var(--text-secondary)', background: 'rgba(0,0,0,.18)', borderRadius: 4, padding: '2px 5px' },
  primaryText: { ...type.body },
  primaryMetrics: { marginTop: 'auto', paddingTop: 14, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 },
  metric: { background: 'var(--bg-elevated)', border: '1px solid var(--border-primary)', borderRadius: 6, padding: '8px 9px', display: 'flex', flexDirection: 'column', gap: 2 },
  metricLabel: { color: 'var(--text-dim)', ...type.label, fontWeight: fontWeight.regular },
  metricValue: { color: 'var(--text-primary)', ...type.caption, ...numeric, fontWeight: fontWeight.semibold },
  placeholder: { color: 'var(--text-dim)', ...type.secondary, padding: 18, textAlign: 'center' },
  suggestions: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', scrollbarGutter: 'stable', paddingRight: 4, alignContent: 'start', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 },
  suggestionCard: { minWidth: 0, border: '1px solid var(--border-primary)', background: 'var(--bg-elevated)', color: 'var(--text-primary)', borderRadius: 6, padding: '10px 11px', textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 7, cursor: 'pointer', fontFamily: 'var(--font-ui)', overflow: 'hidden' },
  candidateTopRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, width: '100%' },
  rankBadge: { ...type.caption, ...numeric, color: 'var(--text-dim)' },
  suggestionReference: { ...type.secondary, fontWeight: fontWeight.semibold, color: 'var(--accent)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  suggestionText: { ...type.secondary, color: 'var(--text-primary)', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: 1.4, fontSize: 12, marginTop: 2 },
  candidateConfidence: { color: 'var(--green)', ...type.caption, ...numeric, fontWeight: fontWeight.bold },
  abbrevBadge: { fontSize: 9, fontWeight: 700, color: 'var(--text-dim)', background: 'var(--chrome-control)', border: '1px solid var(--border-primary)', padding: '1px 4px', borderRadius: 3, letterSpacing: '0.04em' },
  candidateVersionBadge: { fontSize: 9, fontWeight: 600, color: 'var(--text-secondary)', background: 'var(--chrome-control)', border: '1px solid var(--border-primary)', padding: '1px 4px', borderRadius: 3, letterSpacing: '0.04em' },
  confidenceTrack: { display: 'block', height: 3, borderRadius: 999, background: 'var(--bg-elevated)', overflow: 'hidden' },
  confidenceFill: { display: 'block', height: '100%', borderRadius: 999, background: 'linear-gradient(90deg,var(--blue),var(--green))' },
  notice: { flex: '0 0 auto', ...type.caption, color: 'var(--text-dim)', background: 'var(--bsp-raised)', border: '1px solid var(--border-primary)', borderRadius: 'var(--block-radius)', padding: '8px 10px' },
  noticeFault: { flex: '0 0 auto', ...type.caption, color: 'var(--tally-fault)', background: 'rgba(239, 68, 68, 0.10)', border: '1px solid rgba(239, 68, 68, 0.28)', borderRadius: 'var(--block-radius)', padding: '8px 10px' },
};
