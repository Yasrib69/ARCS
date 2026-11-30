// Captions from the browser's own speech recognition (the Web Speech API).
// The browser sends the audio to its vendor's speech service: Google in Chrome.

const RETRY_MS = 1500;
const RECYCLE_MS = 45000;  // a listening session is renewed after this long, at the next pause
const STALL_MS = 8000;     // this much clear sound with no caption means the recognition has stalled

type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: any) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(track?: MediaStreamTrack): void;
  abort(): void;
};

const SpeechRecognition: (new () => Recognition) | undefined =
  typeof window === 'undefined' ? undefined
    : (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

export const speechSupported = Boolean(SpeechRecognition);

export interface Utterance {
  /** Grows with every new phrase; the same phrase keeps its id while it is being spoken */
  id: number;
  text: string;
  final: boolean;
}

export type SpeechState = 'starting' | 'listening' | 'blocked' | 'offline' | 'error';

export interface SpeechOptions {
  /** Says whether there is clear sound right now; lets a silently stalled recognition be noticed */
  isLoud?: () => boolean;
}

/**
 * Starts listening and keeps listening until the returned stop function is called.
 * With `track`, the recognition listens to that microphone track instead of opening the
 * microphone itself, so the page can use the same microphone for its own purposes.
 */
export function startSpeech(
  onUtterance: (utterance: Utterance) => void,
  onState: (state: SpeechState) => void,
  lang = 'en-US',
  track?: MediaStreamTrack,
  options: SpeechOptions = {},
): () => void {
  if (!SpeechRecognition) return () => {};
  const recog = new SpeechRecognition();
  recog.continuous = true;
  recog.interimResults = true;
  recog.lang = lang;
  // Result numbers restart each time recognition restarts; ids must not
  let firstId = 0, nextId = 0, blocked = false, failed = false, stopped = false;
  let lastResult = Date.now(), sessionStart = Date.now(), loudMs = 0, quickEnds = 0, sessionNo = 0;
  onState('starting');
  const begin = () => (track ? recog.start(track) : recog.start());

  recog.onstart = () => {
    sessionNo++;
    sessionStart = lastResult = Date.now();
    loudMs = 0;
    firstId = nextId;
    failed = false;
    onState('listening');
  };
  recog.onresult = (event) => {
    lastResult = Date.now();
    loudMs = 0;
    quickEnds = 0;
    // Finished phrases come one per result; the phrase still being spoken
    // can be split over several results, which are joined into one caption
    let interim = '', interimId: number | null = null;
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i], id = firstId + i;
      nextId = Math.max(nextId, id + 1);
      const text: string = result[0].transcript.trim();
      if (!result.isFinal) {
        interimId ??= id;
        interim += result[0].transcript;
      } else if (text) {
        onUtterance({ id, text, final: true });
      }
    }
    if (interim.trim() && interimId !== null) {
      onUtterance({ id: interimId, text: interim.trim(), final: false });
    }
  };
  recog.onerror = (event) => {
    if (event.error === 'no-speech' || event.error === 'aborted') return;
    failed = true;
    blocked = event.error === 'not-allowed' || event.error === 'service-not-allowed';
    onState(blocked ? 'blocked' : event.error === 'network' ? 'offline' : 'error');
  };
  // The browser stops listening after a pause or an error; keep it going
  recog.onend = () => {
    if (stopped || blocked) return;
    // Sessions that end at once, over and over, are slowed down instead of spinning
    quickEnds = Date.now() - sessionStart < 1000 && lastResult === sessionStart ? quickEnds + 1 : 0;
    const wait = failed ? RETRY_MS : quickEnds >= 3 ? Math.min(500 * quickEnds, 3000) : 0;
    setTimeout(() => {
      if (stopped) return;
      try { begin(); } catch { /* already started */ }
    }, wait);
  };
  begin();

  // Long sessions get sluggish and sometimes stall without any error. Renew the session at a
  // pause, or at once when there is clear sound but no caption for a while.
  const renew = () => {
    const was = sessionNo;
    sessionStart = lastResult = Date.now();
    try { recog.abort(); } catch { /* not running */ }
    // If the browser never reports the end, start again ourselves
    setTimeout(() => {
      if (stopped || sessionNo !== was) return;
      try { begin(); } catch { /* already started */ }
    }, 2000);
  };
  const watchdog = setInterval(() => {
    if (stopped || blocked) return;
    const now = Date.now();
    loudMs = options.isLoud?.() ? loudMs + 500 : 0;
    const quiet = now - lastResult >= 1500;
    if (loudMs >= STALL_MS) { loudMs = 0; renew(); }
    else if (now - sessionStart >= RECYCLE_MS && (quiet || now - sessionStart >= RECYCLE_MS * 2)) renew();
  }, 500);

  return () => {
    stopped = true;
    clearInterval(watchdog);
    recog.abort();
  };
}
