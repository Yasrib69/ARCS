import { type CSSProperties, type ReactNode, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CloseIcon, ExitFullscreenIcon, FlipIcon, FullscreenIcon, LockIcon, Logo, MicIcon, SettingsIcon, StopIcon, TranscriptIcon } from './icons';
import { startMicLevel } from './lib/audio';
import { createDetector, type Detector } from './lib/detector';
import { type Face, FaceTracker } from './lib/faceTracker';
import { DelayMeter, type DelayStats, TARGET_MS } from './lib/delayMeter';
import { SpeakerFusion } from './lib/speakerFusion';
import { speechSupported, type SpeechState, startSpeech, type Utterance } from './lib/speech';
import { copyText, formatTranscript, saveTextFile, transcriptFileName } from './lib/transcriptExport';
import { findName, parseNames, splitByNames } from './lib/nameAlert';
import { ShareWatch } from './lib/micShare';

const DETECT_EVERY_MS = 50;      // face tracking runs at most 20 times a second
const CAPTION_LINGER_MS = 4000;  // how long a finished caption stays on screen
const CAPTION_MAX_CHARS = 110;   // longer captions show only their most recent words
const MAX_LINES = 500;           // transcript lines kept
const SIZES = [['S', 18], ['M', 24], ['L', 34]] as const;
const ALERT_MS = 3000;           // how long the caption glows after your name is heard
const ALERT_BUZZ = [250, 120, 250]; // phone vibration: buzz, pause, buzz

type Facing = 'user' | 'environment';
type Position = 'face' | 'bottom';
type CaptionTheme = 'standard' | 'high-contrast' | 'light';
type CaptionFont =
  | 'system'
  | 'arial'
  | 'verdana'
  | 'georgia'
  | 'monospace';

const CAPTION_FONTS: Record<CaptionFont, string> = {
  system: 'Inter, system-ui, sans-serif',
  arial: 'Arial, sans-serif',
  verdana: 'Verdana, sans-serif',
  georgia: 'Georgia, serif',
  monospace: '"Courier New", monospace',
};
type ViewFace = Face & { left: number };

interface Scene {
  faces: ViewFace[];
  speakerId: number | null;  // the face the caption belongs to
}

interface Caption {
  text: string;
  final: boolean;
}

interface Line {
  key: string;
  time: string;
  text: string;
  final: boolean;
}

const EMPTY_SCENE: Scene = { faces: [], speakerId: null };

const SPEECH_TEXT: Record<SpeechState, string> = {
  starting: 'Starting',
  listening: 'Listening',
  blocked: 'Microphone blocked',
  offline: 'Captions need internet',
  error: 'Reconnecting',
};

function load<T>(key: string, fallback: T): T {
  try {
    const kept = localStorage.getItem('arcs.' + key);
    return kept === null ? fallback : (JSON.parse(kept) as T);
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown): void {
  try { localStorage.setItem('arcs.' + key, JSON.stringify(value)); } catch { /* private window */ }
}

function recentWords(text: string): string {
  if (text.length <= CAPTION_MAX_CHARS) return text;
  const tail = text.slice(-CAPTION_MAX_CHARS);
  return '… ' + tail.slice(tail.indexOf(' ') + 1);
}

// One transcript line. Only a line whose text changed is redrawn, so a long transcript stays cheap
const TranscriptRow = memo(function TranscriptRow({ line, names }: { line: Line; names: string }) {
  const parsed = useMemo(() => parseNames(names), [names]);
  return (
    <div className={'line' + (line.final ? '' : ' interim')}>
      <div className="meta"><time>{line.time}</time></div>
      <span>{parsed.length
        ? splitByNames(line.text, parsed).map((piece, i) => (piece.match ? <mark key={i} className="name">{piece.text}</mark> : piece.text))
        : line.text}</span>
    </div>
  );
});

const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
const isAndroid = /Android/i.test(navigator.userAgent);

// Android only: how the microphone is being used
type MicMode = 'shared' | 'off' | 'failed';
const MIC_TEXT: Record<MicMode, string> = {
  shared: 'Lock on',
  off: 'Lock off',
  failed: 'Sharing failed',
};
const MIC_HINT: Record<MicMode, string> = {
  shared: 'Speaker lock is on: the microphone is shared with the captions',
  off: 'Speaker lock is off on this phone: the microphone is left to the captions',
  failed: 'This phone cannot share the microphone with the captions, so sharing was switched off',
};
const isInstalled = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;
// Phones and tablets have a front and a back camera; a laptop has nothing to flip to
const hasBackCamera = navigator.maxTouchPoints > 0 && window.matchMedia('(pointer: coarse)').matches;

/** Says in plain words why the camera and microphone could not be opened, and what to do. */
async function mediaProblem(error: Error): Promise<string> {
  if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
    return 'No camera or microphone was found on this device.';
  }
  if (error.name === 'NotReadableError' || error.name === 'AbortError') {
    return 'The camera or microphone is being used by another app. Close that app and try again.';
  }
  if (error.name !== 'NotAllowedError' && error.name !== 'SecurityError') {
    return 'Could not open the camera and microphone: ' + error.message;
  }
  // The browser asks once. After a "Block", or a few dismissals, it stops asking,
  // and only the person can switch access back on.
  let blocked: string[] = [];
  try {
    const states = await Promise.all((['camera', 'microphone'] as const).map(async (name) =>
      [name, (await navigator.permissions.query({ name: name as PermissionName })).state] as const));
    blocked = states.filter(([, state]) => state === 'denied').map(([name]) => name);
  } catch {
    // This browser cannot say which one is blocked
  }
  if (!blocked.length) {
    return 'ARCS needs the camera and microphone. Press Start captioning again and choose Allow when the '
      + 'browser asks. If it does not ask, allow them for this device’s browser in the system settings.';
  }
  const where = isInstalled()
    ? 'open this app’s menu, then Settings or App info, then Site settings'
    : 'select the icon at the left of the address bar, then Permissions or Site settings';
  return `Access to the ${blocked.join(' and ')} is blocked for ARCS, so the browser will not ask again. `
    + `To switch it back on, ${where}, allow Camera and Microphone, and reload.`;
}

export default function App() {
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [scene, setScene] = useState<Scene>(EMPTY_SCENE);
  const [caption, setCaption] = useState<Caption | null>(null);
  const [captionShown, setCaptionShown] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [speech, setSpeech] = useState<SpeechState | null>(null);
  const [delay, setDelay] = useState<DelayStats | null>(null);
  const [mirror, setMirror] = useState(true);
  const [aspect, setAspect] = useState(16 / 9);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [compact, setCompact] = useState(false);   // phone-sized screen: the picture fills it completely
  const [full, setFull] = useState(false);        // the video fills the screen and everything else is hidden
  const [barOn, setBarOn] = useState(false);      // the controls shown for a moment when the video is tapped
  const barTimer = useRef(0);
  const measureRef = useRef<HTMLDivElement>(null);   // hidden copy of the caption, used to count lines
  const pager = useRef({ key: '', start: 0 });        // where the caption on screen starts within the sentence
  const [immersive, setImmersive] = useState(false); // a phone held sideways: bars float over the picture
  const [captionSize, setCaptionSize] = useState(() => load('captionSize', 24));
  // Store the user's preferred caption appearance.
const [captionTheme, setCaptionTheme] = useState<CaptionTheme>(() => {
  const saved = load<CaptionTheme>('captionTheme', 'standard');

  return saved === 'high-contrast' || saved === 'light'
    ? saved
    : 'standard';
});
// Store the user's preferred caption font.
const [captionFont, setCaptionFont] = useState<CaptionFont>(() => {
  const saved = load<CaptionFont>('captionFont', 'system');

  return Object.prototype.hasOwnProperty.call(CAPTION_FONTS, saved)
    ? saved
    : 'system';
});
  const [position, setPosition] = useState<Position>(() => load<Position>('captionPosition', 'face'));
  const [showDelay, setShowDelay] = useState(() => load('showDelay', false));
  const [facing, setFacing] = useState<Facing>(() => load<Facing>('camera', 'user'));
  const [showTranscript, setShowTranscript] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [paused, setPaused] = useState(false);
  const [exported, setExported] = useState<'saved' | 'copied' | 'failed' | null>(null);
  const [alertOn, setAlertOn] = useState(() => load('alertOn', false));
  const [alertNames, setAlertNames] = useState(() => load('alertNames', ''));
  const [alerting, setAlerting] = useState(false);
  const [micShare, setMicShare] = useState(() => load('micShare', false));
  const [micMode, setMicMode] = useState<MicMode | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const levelRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);

  // Live state the camera and microphone loops read without waiting for a redraw
  const live = useRef({
    running: false,
    mirror: true,
    speakerId: null as number | null,
    session: 0,
    delay: new DelayMeter(),
    detector: null as Detector | null,
    stream: null as MediaStream | null,
    stops: [] as (() => void)[],
    hideTimer: 0,
    alertTimer: 0,
    rms: 0, rmsAt: 0,            // latest microphone loudness and when it was read
    alerted: new Set<string>(),  // sentences that already set off the alert
    shareTrack: null as MediaStreamTrack | null,  // microphone track handed to the speech recognition (Android)
    shareWatch: null as ShareWatch | null,        // notices when that does not work
    wakeLock: null as { release(): Promise<void> } | null,
    speechStop: null as (() => void) | null,
  });

  // ---------- name alert ----------

  const names = useMemo(() => parseNames(alertNames), [alertNames]);
  // The speech loop reads the current settings from here without waiting for a redraw
  const watch = useRef({ on: false, names: [] as string[] });
  watch.current = { on: alertOn, names };

  /** Makes the caption glow and the phone buzz (where the device can vibrate). */
  const fireAlert = useCallback(() => {
    const state = live.current;
    setAlerting(true);
    clearTimeout(state.alertTimer);
    state.alertTimer = window.setTimeout(() => setAlerting(false), ALERT_MS);
    try { navigator.vibrate?.(ALERT_BUZZ); } catch { /* this device cannot vibrate */ }
  }, []);

  /** The text with the listener's name picked out, when the alert is on. */
  const marked = (text: string): ReactNode =>
    alertOn && names.length
      ? splitByNames(text, names).map((piece, i) => (piece.match ? <mark key={i} className="name">{piece.text}</mark> : piece.text))
      : text;

  // ---------- faces ----------

  // ARCS captions one speaker (in a classroom, the professor). With several faces in view,
  // the speaker is the one whose lip movement matches the sound; failing that, whoever's
  // mouth moves most. The caption stays with that face through pauses in the speech.
  const showFaces = useCallback((faces: Face[], lockedSpeaker: number | null) => {
    const state = live.current;
    // A selfie view is shown like a mirror, so the horizontal position is flipped to match
    const placed: ViewFace[] = faces.map((f) => ({ ...f, left: state.mirror ? 1 - f.x - f.width : f.x }));

    const talking = faces.filter((f) => f.speaking).sort((a, b) => b.mouthActivity - a.mouthActivity)[0];
    if (lockedSpeaker != null) state.speakerId = lockedSpeaker;
    else if (talking && !faces.some((f) => f.speakerScore > 0)) state.speakerId = talking.id;
    const speaker = faces.find((f) => f.id === state.speakerId)
      ?? [...faces].sort((a, b) => b.width * b.height - a.width * a.height)[0]
      ?? null;
    state.speakerId = speaker ? speaker.id : null;
    setScene({ faces: placed, speakerId: state.speakerId });
  }, []);

  // ---------- captions ----------

  // Like subtitles: the caption fills two lines, and when they are full it is cleared and the next
  // words start a fresh page. Pages are counted from the start of the sentence, so a page never
  // changes while it is on screen.
  const captionPage = (text: string, key: string): string => {
    const el = measureRef.current, page = pager.current;
    const words = text.split(/\s+/).filter(Boolean);
    if (page.key !== key || page.start >= words.length) { page.key = key; page.start = 0; }
    if (!el) return recentWords(text);
    const limit = parseFloat(getComputedStyle(el).lineHeight) * 2 + 1;
    const fits = (from: number, to: number) => { el.textContent = words.slice(from, to).join(' '); return el.scrollHeight <= limit; };
    while (page.start < words.length - 1 && !fits(page.start, words.length)) {
      let n = page.start + 1;
      while (n < words.length && fits(page.start, n + 1)) n++;
      page.start = n;   // the first word that does not fit begins the next page
    }
    return words.slice(page.start).join(' ');
  };

  const showUtterance = useCallback((utterance: Utterance) => {
    const state = live.current;
    const key = state.session + '-' + utterance.id;
    state.shareWatch?.gotCaption();

    // The listener's name was said: once per sentence, even while the sentence is still growing
    if (watch.current.on && !state.alerted.has(key) && findName(utterance.text, watch.current.names)) {
      state.alerted.add(key);
      fireAlert();
    }

    setCaption({ text: captionPage(utterance.text, key), final: utterance.final });
    setCaptionShown(true);
    clearTimeout(state.hideTimer);
    if (utterance.final) state.hideTimer = window.setTimeout(() => setCaptionShown(false), CAPTION_LINGER_MS);

    setLines((previous) => {
      const at = previous.findIndex((line) => line.key === key);
      const line: Line = {
        key,
        time: at >= 0 ? previous[at].time : new Date().toLocaleTimeString(),
        text: utterance.text,
        final: utterance.final,
      };
      if (at >= 0) return previous.map((old, i) => (i === at ? line : old));
      return [...previous, line].slice(-MAX_LINES);
    });

    // Caption delay: from the moment speech started to the moment its first words are on screen.
    // The clock is read after the browser has drawn the caption.
    if (state.delay.awaitingCaption(key)) {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const stats = state.delay.captionShown(key, performance.now());
        if (stats) setDelay(stats);
      }));
    }
  }, [fireAlert]);

  // ---------- start / stop ----------

  const stop = useCallback(() => {
    const state = live.current;
    state.running = false;
    for (const stopPart of state.stops) stopPart();
    state.stops = [];
    state.stream?.getTracks().forEach((track) => track.stop());
    state.stream = null;
    void state.wakeLock?.release().catch(() => {});
    state.wakeLock = null;
    clearTimeout(state.hideTimer);
    clearTimeout(state.alertTimer);
    setAlerting(false);
    state.speakerId = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    if (levelRef.current) levelRef.current.style.width = '0';
    setScene(EMPTY_SCENE);
    setCaptionShown(false);
    setSpeech(null);
    setMicMode(null);
    setLines((previous) => previous.map((line) => (line.final ? line : { ...line, final: true })));
    setRunning(false);
    setPaused(false);
    setStarting(false);
  }, []);

  /**
   * This phone's browser cannot share the microphone with the speech recognition: sound arrives
   * but no captions do. Switch sharing off for good, free the microphone for the recognition,
   * and carry on with captions only (no speaker lock or delay meter on this phone).
   */
  const giveUpSharing = useCallback(() => {
    const state = live.current;
    if (!state.shareTrack) return;
    state.shareTrack = null;
    state.shareWatch = null;
    save('micShare', false);
    setMicShare(false);
    setMicMode('failed');
    state.speechStop?.();
    state.speechStop = null;
    state.stream?.getAudioTracks().forEach((track) => track.stop());
    if (levelRef.current) levelRef.current.style.width = '0';
    // Give the phone a moment to release the microphone before the recognition takes it
    window.setTimeout(() => {
      if (state.running && !state.shareTrack) state.speechStop = startSpeech(showUtterance, setSpeech, 'en-US', undefined, {
        isLoud: () => performance.now() - state.rmsAt < 1000 && state.rms >= 0.03,
      });
    }, 400);
  }, [showUtterance]);

  const start = useCallback(async (camera: Facing) => {
    const state = live.current;
    // Android: the page only uses the microphone itself when the person has switched this on
    const sharing = isAndroid && load('micShare', false);
    setStarting(true);
    setError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('This page cannot use the camera here. Open it over https, or on localhost.');
      setStarting(false);
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: camera } },
        audio: isAndroid && !sharing
          ? false
          : { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (err) {
      setError(await mediaProblem(err as Error));
      setStarting(false);
      return;
    }
    try {
      state.detector ??= await createDetector();
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      setError('Could not load face tracking on this device.');
      setStarting(false);
      return;
    }

    const video = videoRef.current!;
    video.srcObject = stream;
    await video.play().catch(() => {});
    state.stream = stream;
    state.shareTrack = sharing ? stream.getAudioTracks()[0] ?? null : null;
    state.shareWatch = state.shareTrack ? new ShareWatch() : null;
    setMicMode(!isAndroid ? null : state.shareTrack ? 'shared' : 'off');
    state.running = true;
    state.session++;
    state.delay = new DelayMeter();
    setDelay(null);
    // Only a camera that faces the user is shown mirrored
    state.mirror = stream.getVideoTracks()[0]?.getSettings().facingMode !== 'environment';
    setMirror(state.mirror);
    if (video.videoWidth) setAspect(video.videoWidth / video.videoHeight);

    const tracker = new FaceTracker({ fusion: new SpeakerFusion() });
    const detector = state.detector;

    // Microphone loudness: the level meter, finding the speaker, and timing the captions
    if (stream.getAudioTracks().length) state.stops.push(startMicLevel(stream, (rms) => {
      const now = performance.now();
      if (levelRef.current) levelRef.current.style.width = Math.min(100, rms * 500) + '%';
      tracker.pushAudioLevel(rms, now / 1000);
      state.delay.audioLevel(rms, now);
      state.shareWatch?.level(rms, now);
      state.rms = rms; state.rmsAt = now;
      if (state.shareWatch?.failed) giveUpSharing();
    }));

    // Face tracking, on this device
    let frame = 0, lastDetect = 0, every = DETECT_EVERY_MS;
    const tick = () => {
      if (!state.running) return;
      const now = performance.now();
      if (video.readyState >= 2 && video.videoWidth && now - lastDetect >= every) {
        lastDetect = now;
        try {
          showFaces(tracker.update(detector.detect(video, now), now / 1000), tracker.activeSpeakerId);
        } catch {
          // A frame that cannot be read is skipped
        }
        // A phone that gets hot or busy takes longer per frame; track less often instead of falling behind
        const took = performance.now() - now;
        every = Math.max(DETECT_EVERY_MS, Math.min(250, Math.round(every * 0.8 + took * 2 * 0.2)));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    state.stops.push(() => cancelAnimationFrame(frame));

    if (speechSupported) {
      state.speechStop = startSpeech(showUtterance, (speechState) => {
        setSpeech(speechState);
        // An error while sharing the microphone is the same failure, noticed sooner
        if (speechState === 'error' && state.shareTrack) giveUpSharing();
      }, 'en-US', state.shareTrack ?? undefined, {
        isLoud: () => performance.now() - state.rmsAt < 1000 && state.rms >= 0.03,
      });
      state.stops.push(() => { state.speechStop?.(); state.speechStop = null; });
    }

    // Keep the screen on while captioning, where the device allows it
    try { state.wakeLock = await (navigator as any).wakeLock?.request('screen'); } catch { /* not allowed */ }

    setRunning(true);
    setStarting(false);
  }, [showFaces, showUtterance, giveUpSharing]);

  useEffect(() => stop, [stop]);

  // While developing, lets faces, sound and speech be fed in by hand where there is no camera
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as any).__arcs = {
      faces: showFaces,
      aspect: setAspect,
      say: showUtterance,
      level: (rms: number) => live.current.delay.audioLevel(rms, performance.now()),
      run: () => { live.current.session++; live.current.delay = new DelayMeter(); setDelay(null); setRunning(true); },
    };
  }, [showFaces, showUtterance]);

  // ---------- transcript: save and copy ----------

  const exportTimer = useRef(0);
  const flashExported = (result: 'saved' | 'copied' | 'failed') => {
    setExported(result);
    clearTimeout(exportTimer.current);
    exportTimer.current = window.setTimeout(() => setExported(null), 2000);
  };
  const saveTranscript = () => {
    saveTextFile(transcriptFileName(), formatTranscript(lines));
    flashExported('saved');
  };
  const copyTranscript = async () => {
    flashExported((await copyText(formatTranscript(lines))) ? 'copied' : 'failed');
  };

  // Full screen, like a video player: only the picture and captions; tap it to bring the controls back
  useEffect(() => {
    const onChange = () => { setFull(Boolean(document.fullscreenElement)); setBarOn(false); };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) {
      try { (screen.orientation as any)?.unlock?.(); } catch { /* not locked */ }
      void document.exitFullscreen?.().catch(() => {});
    } else {
      void (document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }) ?? Promise.reject())
        .then(() => (screen.orientation as any)?.lock?.('landscape'))  // held sideways, like a video
        .catch(() => {});
    }
  };
  const showBar = () => {
    setBarOn(true);
    clearTimeout(barTimer.current);
    barTimer.current = window.setTimeout(() => setBarOn(false), 3500);
  };
  const stopByUser = () => {
    if (document.fullscreenElement) toggleFull();
    stop();
  };

  const flipCamera = () => {
    const next: Facing = facing === 'user' ? 'environment' : 'user';
    setFacing(next);
    save('camera', next);
    if (running) {
      stop();
      void start(next);
    }
  };
    const togglePause = () => {
    const state = live.current;
    const next = !paused;
    state.stream?.getAudioTracks().forEach((track) => { track.enabled = !next; });
    if (next) {
      state.speechStop?.();
      state.speechStop = null;
      setSpeech(null);
    } else if (speechSupported) {
      state.speechStop = startSpeech(showUtterance, setSpeech, 'en-US', state.shareTrack ?? undefined);
    }
    setPaused(next);
  };

  // ---------- layout ----------

  // The video area is the largest box of the camera's shape that fits the space
  useEffect(() => {
    const wrap = wrapRef.current!;
    const observer = new ResizeObserver(() => {
      setBox({ width: wrap.clientWidth, height: wrap.clientHeight });
      setCompact(window.matchMedia('(max-width: 860px), (orientation: landscape) and (max-height: 520px)').matches);
      setImmersive(window.matchMedia('(orientation: landscape) and (max-height: 520px)').matches);
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);
  // On a portrait phone the picture fills the whole area (a little is cropped at the sides)
  // when its shape is close enough to the screen's; otherwise it keeps its own shape
  // On a phone the picture always fills the whole area (the edges that do not fit are cropped)
  const fill = compact || full;
  const stageW = fill ? box.width : Math.min(box.width, box.height * aspect);
  const stageH = fill ? box.height : stageW / aspect;
  // Where the picture is drawn inside the stage (scaled to cover it)
  const picW = Math.max(stageW, stageH * aspect), picH = picW / aspect;
  const picX = (stageW - picW) / 2, picY = (stageH - picH) / 2;

  // The caption sits under the speaker's face when that is wanted and the face is in view;
  // otherwise it sits along the bottom like ordinary subtitles
  const speakerFace = position === 'face' ? scene.faces.find((f) => f.id === scene.speakerId) : undefined;

  useLayoutEffect(() => {
    const el = captionRef.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight, margin = 10;
    const low = immersive && !full ? 56 : 0; // keeps captions clear of the bar floating at the bottom
    let x = (stageW - w) / 2, y = stageH - h - 24 - low;
    if (speakerFace) {
      x = picX + (speakerFace.left + speakerFace.width / 2) * picW - w / 2;
      y = picY + (speakerFace.y + speakerFace.height) * picH + 14;
    }
    x = Math.max(margin, Math.min(x, stageW - w - margin));
    y = Math.max(margin, Math.min(y, stageH - h - margin - low));
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }, [speakerFace, caption, captionShown, captionSize, stageW, stageH, immersive, full, fill, picX, picY, picW, picH]);

  useEffect(() => {
    const el = transcriptRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  // ---------- view ----------

  const status = !running ? '' : paused ? 'Paused' : !speechSupported ? 'Face tracking only' : speech ? SPEECH_TEXT[speech] : '';
  const statusBad = speech === 'blocked' || speech === 'offline' || speech === 'error';
  

  return (
     <div
  className={'app' + (full ? ' full' : '') + (barOn ? ' bar' : '')}
  data-caption-theme={captionTheme}
  style={{
    '--caption-size': captionSize + 'px',
    '--caption-font': CAPTION_FONTS[captionFont],
  } as CSSProperties}
>
      <header className="top">
        <Logo />
        <h1>ARCS</h1>
        <p className="tagline">Live captions</p>
        <span className="grow" />
        {status && (
          <span className={'chip' + (statusBad ? ' bad' : '')}><i />{status}</span>
        )}
        <button className="icon-btn only-narrow" aria-label="Transcript" aria-expanded={showTranscript}
          onClick={() => setShowTranscript(!showTranscript)}><TranscriptIcon /></button>
        <button className="icon-btn" aria-label="Settings" aria-expanded={showSettings}
          onClick={() => setShowSettings(!showSettings)}><SettingsIcon /></button>
      </header>

      {showSettings && (
        <>
          <div className="scrim" onClick={() => setShowSettings(false)} />
          <section className="settings" aria-label="Settings">
            <header>
              <h2>Settings</h2>
              <button className="icon-btn" aria-label="Close settings" onClick={() => setShowSettings(false)}>
                <CloseIcon />
              </button>
            </header>

            <div className="row">
              <div><b>Caption size</b></div>
              <div className="segmented">
                {SIZES.map(([label, size]) => (
                  <button key={size} aria-pressed={captionSize === size}
                    onClick={() => { setCaptionSize(size); save('captionSize', size); }}>{label}</button>
                ))}
              </div>
            </div>
            <div className="row">
  <div>
    <b>Caption font</b>
    <small>
      Choose a font that supports your reading comfort.
    </small>
  </div>

  <select
    className="caption-font-select"
    aria-label="Caption font"
    value={captionFont}
    onChange={(event) => {
      const next = event.target.value as CaptionFont;
      setCaptionFont(next);
      save('captionFont', next);
    }}
  >
    <option value="system">Default</option>
    <option value="arial">Arial</option>
    <option value="verdana">Verdana</option>
    <option value="georgia">Georgia</option>
    <option value="monospace">Monospace</option>
  </select>
</div>
            <div className="row caption-theme-setting">
  <div>
    <b>Caption appearance</b>
    <small>
      Choose a color scheme that supports your
      reading comfort and visual accessibility.
    </small>
  </div>

  <div
    className="segmented"
    role="group"
    aria-label="Caption appearance"
  >
    {([
      ['Standard', 'standard'],
      ['High contrast', 'high-contrast'],
      ['Light', 'light'],
    ] as const).map(([label, theme]) => (
      <button
        key={theme}
        type="button"
        aria-pressed={captionTheme === theme}
        onClick={() => {
          setCaptionTheme(theme);
          save('captionTheme', theme);
        }}
      >
        {label}
      </button>
    ))}
  </div>

  <div className="caption-theme-preview">
    Welcome to today's lecture.
  </div>
</div>

            <div className="row">
              <div>
                <b>Caption position</b>
                <small>Under the speaker's face, or along the bottom like subtitles.</small>
              </div>
              <div className="segmented">
                {(['face', 'bottom'] as const).map((where) => (
                  <button key={where} aria-pressed={position === where}
                    onClick={() => { setPosition(where); save('captionPosition', where); }}>
                    {where === 'face' ? 'Face' : 'Bottom'}
                  </button>
                ))}
              </div>
            </div>

            {isAndroid && (
              <div className="row">
                <div>
                  <b>Share mic with captions</b>
                  <small>Lets the speaker lock and caption delay work on this phone. Applies the next time you tap Start. If your browser cannot do it, ARCS switches this off by itself.</small>
                </div>
                <button className="switch" role="switch" aria-checked={micShare} aria-label="Share mic with captions"
                  onClick={() => { setMicShare(!micShare); save('micShare', !micShare); }}><i /></button>
              </div>
            )}

            <div className="row">
              <div>
                <b>Name alert</b>
                <small>When your name is said, the caption glows and your phone buzzes (phones that can vibrate).</small>
              </div>
              <button className="switch" role="switch" aria-checked={alertOn} aria-label="Name alert"
                onClick={() => { setAlertOn(!alertOn); save('alertOn', !alertOn); }}><i /></button>
            </div>
            {alertOn && (
              <div className="name-field">
                <input type="text" value={alertNames} aria-label="Your name and other spellings"
                  placeholder="Your name, and other spellings, separated by commas"
                  autoCapitalize="off" autoCorrect="off" spellCheck={false}
                  onChange={(event) => { setAlertNames(event.target.value); save('alertNames', event.target.value); }} />
                <button className="btn small" onClick={fireAlert}>Test</button>
              </div>
            )}

            <div className="row">
              <div>
                <b>Show caption delay</b>
                <small>Measures the time from the start of speech to its first words appearing on
                  screen. The target is under {TARGET_MS} ms.</small>
              </div>
              <button className="switch" role="switch" aria-checked={showDelay} aria-label="Show caption delay"
                onClick={() => { setShowDelay(!showDelay); save('showDelay', !showDelay); }}><i /></button>
            </div>

            <p className="hint"><LockIcon /> Video is processed on this device and never sent anywhere. Speech is
              turned into text by your browser's speech service (Google in Chrome), which needs internet.</p>
            {isIos && !isInstalled() && (
              <p className="hint">To install on iPhone or iPad: tap Share, then Add to Home Screen.</p>
            )}
          </section>
        </>
      )}

      <main className="main">
        <section className="viewer">
          <div className="stage-wrap" ref={wrapRef}>
            <div className={'stage' + (running ? ' on' : '')} style={{ width: stageW, height: stageH }} onClick={() => full && (barOn ? setBarOn(false) : showBar())}>
              <video ref={videoRef} className={mirror ? 'mirror' : ''} autoPlay muted playsInline
                onLoadedMetadata={(event) => {
                  const video = event.currentTarget;
                  if (video.videoWidth) setAspect(video.videoWidth / video.videoHeight);
                }}
                onResize={(event) => {
                  // The phone was turned: the camera picture changes shape
                  const video = event.currentTarget;
                  if (video.videoWidth) setAspect(video.videoWidth / video.videoHeight);
                }} />
              {scene.faces.map((face) => (
                <div key={face.id} className={'face' + (face.id === scene.speakerId ? ' speaker' : '')}
                  style={{
                    left: picX + face.left * picW,
                    top: picY + face.y * picH,
                    width: face.width * picW,
                    height: face.height * picH,
                  }} />
              ))}
              <div ref={measureRef} className="caption-measure" aria-hidden="true"
                style={{ width: Math.max(80, Math.min(stageW * 0.86, 560) - 32) }} />
              <div ref={captionRef} aria-hidden="true"
                className={'caption' + (captionShown && caption ? ' show' : '')
                  + (caption && !caption.final ? ' interim' : '') + (alerting ? ' alert' : '')}>
                <div className="caption-text">{caption && marked(caption.text)}</div>
              </div>
              {/* {running && compact && box.height > box.width && (
                <div className="rotate-hint">Turn your phone sideways for the best view</div>
              )} */}
              {running && (
                <button className="btn danger stop-btn" onClick={stopByUser}>
                  <StopIcon /> Stop
                </button>
              )}
              {running && (
                <button className="fs-btn" onClick={(event) => { event.stopPropagation(); toggleFull(); }}
                  aria-label={full ? 'Exit full screen' : 'Full screen'}>
                  {full ? <ExitFullscreenIcon /> : <FullscreenIcon />}
                </button>
              )}
              {running && full && barOn && (
                <div className="full-bar" onClick={(event) => event.stopPropagation()}>
                  {hasBackCamera && <button className="btn" onClick={() => { flipCamera(); showBar(); }} disabled={starting}><FlipIcon /> Flip</button>}
                  <button className="btn" onClick={() => { togglePause(); showBar(); }}>{paused ? 'Unmute' : 'Mute'}</button>
                  <button className="btn danger" onClick={stopByUser}><StopIcon /> Stop</button>
                </div>
              )}
              {running && (
                <button className="btn pause-btn" onClick={togglePause}
                  aria-label={paused ? 'Resume captions' : 'Pause captions'}>
                  {paused ? 'Unmute' : 'Mute'}
                </button>
              )}
            </div>

            {!running && (
              <div className="intro">
                <Logo size={56} />
                <h2>Hello, and Welcome to</h2>
                <h1>A.R.C.S.</h1>
                <p>Augmented Reality Captioning System</p>
                <p>ARCS listens to the speaker, turns speech into text, and places the captions right
                  below their face.</p>
                <button className="btn primary big" disabled={starting} onClick={() => start(facing)}>
                  {starting ? 'Starting…' : 'Start captioning'}
                </button>
                <p className="privacy"><LockIcon /> Video never leaves this device</p>
                {!speechSupported && (
                  <p className="note">This browser has no built-in speech recognition, so only face tracking
                    will run. For captions, use Chrome or Edge.</p>
                )}
                {error && <p className="error" role="alert">{error}</p>}
              </div>
            )}
          </div>

          {running && (
            <div className="dock">
              <div className="mic" title="Microphone level"><MicIcon /><div className="meter"><div ref={levelRef} /></div>
                {micMode && <span className={'mic-mode' + (micMode === 'failed' ? ' bad' : '')} title={MIC_HINT[micMode]}>{MIC_TEXT[micMode]}</span>}
              </div>
              {showDelay && (
                <div className={'delay' + (delay && delay.lastMs > TARGET_MS ? ' over' : '')}
                  title="Time from the start of speech to its first words on screen">
                  <span>Caption delay</span>
                  {delay
                    ? <><b>{Math.round(delay.lastMs)} ms</b><small>avg {Math.round(delay.meanMs)} ms over {delay.count}</small></>
                    : <small>waiting for speech</small>}
                </div>
              )}
              <span className="grow" />
              {hasBackCamera && (
                <button className="btn" onClick={flipCamera} disabled={starting}><FlipIcon /> Flip camera</button>
              )}
              
            </div>
          )}
        </section>

        {showTranscript && <div className="scrim only-narrow" onClick={() => setShowTranscript(false)} />}
        <aside className={'side' + (showTranscript ? ' open' : '')}>
          <header>
            <h2>Transcript</h2>
            {lines.length > 0 && <span className="count">{lines.length}</span>}
            <span className="grow" />
            <button className="btn small" disabled={lines.length === 0} onClick={copyTranscript}>
              {exported === 'copied' ? 'Copied' : exported === 'failed' ? 'Not copied' : 'Copy'}
            </button>
            <button className="btn small" disabled={lines.length === 0} onClick={saveTranscript}>
              {exported === 'saved' ? 'Saved' : 'Save'}
            </button>
            <button className="btn small" disabled={lines.length === 0} onClick={() => setLines([])}>Clear</button>
            <button className="icon-btn only-narrow" aria-label="Close transcript"
              onClick={() => setShowTranscript(false)}><CloseIcon /></button>
          </header>
          <div className="lines" ref={transcriptRef} aria-live="polite">
            {lines.length === 0 && (
              <div className="empty">
                <TranscriptIcon />
                <p>Everything that is said is kept here, so nothing is missed if you look away.</p>
              </div>
            )}
            {lines.map((line) => (
              <TranscriptRow key={line.key} line={line} names={alertOn ? alertNames : ''} />
            ))}
          </div>
        </aside>
      </main>
    </div>
  );
}
