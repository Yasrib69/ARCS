// Captions from the browser's own speech recognition (the Web Speech API).
// The browser sends the audio to its vendor's speech service: Google in Chrome.

const RETRY_MS = 1500;

type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: any) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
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

/** Starts listening and keeps listening until the returned stop function is called. */
export function startSpeech(
  onUtterance: (utterance: Utterance) => void,
  onState: (state: SpeechState) => void,
  lang = 'en-US',
): () => void {
  if (!SpeechRecognition) return () => {};
  const recog = new SpeechRecognition();
  recog.continuous = true;
  recog.interimResults = true;
  recog.lang = lang;
  // Result numbers restart each time recognition restarts; ids must not
  let firstId = 0, nextId = 0, blocked = false, failed = false, stopped = false;
  onState('starting');

  recog.onstart = () => {
    firstId = nextId;
    failed = false;
    onState('listening');
  };
  recog.onresult = (event) => {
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
    setTimeout(() => {
      if (stopped) return;
      try { recog.start(); } catch { /* already started */ }
    }, failed ? RETRY_MS : 0);
  };
  recog.start();

  return () => {
    stopped = true;
    recog.abort();
  };
}
