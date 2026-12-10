import type { AudioOutputDevice } from '../types';

/**
 * Enumerate all available audio output devices (HDMI, Dante, Sound Desk, Headphone jack, USB Audio).
 */
export async function getAudioOutputDevices(): Promise<AudioOutputDevice[]> {
  try {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audiooutput')
      .map((d, index) => ({
        deviceId: d.deviceId,
        label: d.label || `Audio Output ${index + 1} (${d.deviceId ? d.deviceId.slice(0, 8) : 'default'})`,
        /* The hardware behind a device. `default` and the interface it names
           have different ids and the same speakers, so only this says whether
           two ids would be heard in the same place. */
        groupId: d.groupId || '',
      }));
  } catch (err) {
    console.warn('[AudioOutput] Could not enumerate audio output devices:', err);
    return [];
  }
}

/**
 * Check if a specific audio device ID exists among active system devices.
 */
export async function isAudioOutputDeviceAvailable(deviceId?: string): Promise<boolean> {
  if (!deviceId || deviceId === 'default' || deviceId === '') return true;
  try {
    const devices = await getAudioOutputDevices();
    return devices.some((d) => d.deviceId === deviceId);
  } catch {
    return false;
  }
}

/**
 * Resolves a requested device ID against active devices; if disconnected/stale, falls back to 'default'.
 */
export function resolveValidAudioDeviceId(
  requestedId?: string,
  availableDevices?: AudioOutputDevice[]
): string {
  if (!requestedId || requestedId === 'default' || requestedId === '') {
    return 'default';
  }
  if (!availableDevices || availableDevices.length === 0) {
    return requestedId;
  }
  const match = availableDevices.some((d) => d.deviceId === requestedId);
  return match ? requestedId : 'default';
}

/**
 * Where the crew chat's own audio may be heard — never the program output.
 *
 * The program device is what feeds the hall, so a voice note played there is a
 * private message read out to the room. Two candidates are tried and nothing
 * else: the cue/headphones pair the operator configured, and — only when the
 * program device is a named one — the system default. Walking every output
 * instead would eventually pick the projector's own speakers, which is the
 * same mistake by another name. When neither is a different piece of hardware
 * the answer is null, and the caller refuses to play rather than guess at
 * what the room can hear.
 *
 * Two device ids can be the same hardware: `default` is the system default
 * wearing another name, and one interface can publish several outputs. groupId
 * is what tells those apart, so it is compared when both ids have one.
 */
export function pickChatAudioDevice(input: {
  programId?: string;
  cueId?: string;
  devices?: AudioOutputDevice[];
}): AudioOutputDevice | null {
  const devices = input.devices || [];
  const program = input.programId || 'default';
  const byId = new Map(devices.map((device) => [device.deviceId, device]));

  const groupOf = (id: string) => byId.get(id)?.groupId || '';
  const sameHardware = (a: string, b: string) => {
    if (a === b) return true;
    const groupA = groupOf(a);
    const groupB = groupOf(b);
    return Boolean(groupA && groupB && groupA === groupB);
  };

  /* A program device of `default` means the hall is whatever the system plays
     to, so the system default is not a second candidate — it is the same
     output, and only a separately configured cue pair is safe. */
  const candidates = [input.cueId || '', program === 'default' ? '' : 'default'];
  const chosen = candidates.find((id) => id !== '' && !sameHardware(id, program));
  if (!chosen) return null;
  const known = byId.get(chosen);
  return { deviceId: chosen, label: known?.label || (chosen === 'default' ? 'System default' : chosen) };
}

/**
 * Attach audio sink ID (setSinkId) to an HTML media element (video or audio)
 * with automatic validation and seamless fallback to system default if unavailable.
 */
export async function attachAudioOutputSink(
  element: HTMLMediaElement | null,
  deviceId?: string,
  options: { fallbackToDefault?: boolean } = {}
): Promise<boolean> {
  if (!element) return false;
  const targetId = deviceId || 'default';

  // Check if setSinkId is supported on HTMLMediaElement in Chromium
  if (typeof (element as any).setSinkId !== 'function') {
    return false;
  }

  try {
    await (element as any).setSinkId(targetId);
    return true;
  } catch (err) {
    console.warn(`[AudioOutput] Failed to set sinkId to "${targetId}", falling back to default device:`, err);
    /* Chat audio passes fallbackToDefault:false. On a desk whose program
       output is the system default, "fall back to default" is "fall back to
       the hall" — silence with a notice is the only safe answer. */
    if (options.fallbackToDefault === false) return false;
    if (targetId !== 'default' && targetId !== '') {
      try {
        await (element as any).setSinkId('');
        return true;
      } catch (fallbackErr) {
        console.warn('[AudioOutput] Fallback to default sinkId also failed:', fallbackErr);
      }
    }
  }
  return false;
}

/**
 * Route an AudioContext sink to a specific device with safe default fallback.
 */
export async function routeAudioContextSink(
  ctx: AudioContext | null | undefined,
  deviceId?: string
): Promise<boolean> {
  if (!ctx || typeof (ctx as any).setSinkId !== 'function') return false;
  const targetId = deviceId || 'default';

  try {
    await (ctx as any).setSinkId(targetId);
    return true;
  } catch (err) {
    console.warn(`[AudioOutput] Failed to route AudioContext to "${targetId}", attempting fallback:`, err);
    if (targetId !== 'default' && targetId !== '') {
      try {
        await (ctx as any).setSinkId('default');
        return true;
      } catch (_) {}
    }
  }
  return false;
}

/**
 * Subscribe to hardware audio device plug/unplug changes.
 * Returns an unsubscription cleanup function.
 */
export function subscribeAudioDeviceChanges(callback: () => void): () => void {
  const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
  if (!media?.addEventListener) return () => {};

  const handler = () => {
    try {
      callback();
    } catch (err) {
      console.warn('[AudioOutput] Error during devicechange callback:', err);
    }
  };

  media.addEventListener('devicechange', handler);
  return () => {
    media.removeEventListener('devicechange', handler);
  };
}
