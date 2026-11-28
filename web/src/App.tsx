import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { startMicLevel } from './lib/audio';
import { createDetector, type Detector } from './lib/detector';
import { type Face, FaceTracker } from './lib/faceTracker';
import { SpeakerFusion } from './lib/speakerFusion';
import { speechSupported, type SpeechState, startSpeech, type Utterance } from './lib/speech';

const DETECT_EVERY_MS = 50;      // face tracking runs at most 20 times a second
const CAPTION_LINGER_MS = 4000;  // how long a finished caption stays on screen
const CAPTION_MAX_CHARS = 110;   // longer captions show only their most recent words
const MAX_LINES = 500;           // transcript lines kept
const COLOURS = ['#4c9aff', '#f5a524', '#4cd07d', '#ff6b6b', '#b18cff'];
const SIZES = [['S', 18], ['M', 24], ['L', 34]] as const;

const colourOf = (id: number) => COLOURS[id % COLOURS.length];
const nameOf = (id: number) => 'Speaker ' + String.fromCharCode(65 + (id % 26));

type Facing = 'user' | 'environment';
type Loudness = '' | 'soft' | 'loud';
type ViewFace = Face & { left: number };

interface Scene {
  faces: ViewFace[];
  anchorId: number | null;   // face the caption is attached to
  lockedId: number | null;   // face whose lips match the sound
  talkingId: number | null;  // face whose mouth moves most
}

interface Caption {
  text: string;
  who: number | null;
  final: boolean;
  loudness: Loudness;
}

interface Line {
  key: string;
  time: string;
  who: number | null;
  text: string;
  final: boolean;
}

const EMPTY_SCENE: Scene = { faces: [], anchorId: null, lockedId: null, talkingId: null };

const SPEECH_TEXT: Record<SpeechState, string> = {
  starting: 'Captions starting',
  listening: 'Listening',
  blocked: 'Microphone blocked',
  offline: 'Captions need internet',
  error: 'Captions stopped, retrying',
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

const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
const isInstalled = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;

export default function App() {
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [scene, setScene] = useState<Scene>(EMPTY_SCENE);
  const [caption, setCaption] = useState<Caption | null>(null);
  const [captionShown, setCaptionShown] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [speech, setSpeech] = useState<SpeechState | null>(null);
  const [mirror, setMirror] = useState(true);
  const [aspect, setAspect] = useState(16 / 9);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [captionSize, setCaptionSize] = useState(() => load('captionSize', 24));
  const [lockOn, setLockOn] = useState(() => load('speakerLock', false));
  const [facing, setFacing] = useState<Facing>(() => load<Facing>('camera', 'user'));
  const [showTranscript, setShowTranscript] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<any>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const levelRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);

  // Live state the camera and microphone loops read without waiting for a redraw
  const live = useRef({
    running: false,
    lockOn,
    mirror: true,
    activeFaceId: null as number | null,
    faceCount: 0,
    session: 0,
    speechAvg: 0,
    speechBase: 0,
    speakerOf: new Map<string, number | null>(),
    detector: null as Detector | null,
    stream: null as MediaStream | null,
    stops: [] as (() => void)[],
    hideTimer: 0,
    wakeLock: null as { release(): Promise<void> } | null,
  });
  live.current.lockOn = lockOn;

  // ---------- faces ----------

  const showFaces = useCallback((faces: Face[], lockedSpeaker: number | null) => {
    const state = live.current;
    const lock = state.lockOn;
    const speakerId = lock ? lockedSpeaker : null;
    // A selfie view is shown like a mirror, so the horizontal position is flipped to match
    const placed: ViewFace[] = faces.map((f) => ({ ...f, left: state.mirror ? 1 - f.x - f.width : f.x }));

    // The caption goes to whoever's mouth is moving most; when nobody is visibly
    // talking it stays where it was, and otherwise picks the largest face.
    // The speaker lock (mouth movement matched to the sound) decides when it has an answer.
    const talking = faces.filter((f) => f.speaking).sort((a, b) => b.mouthActivity - a.mouthActivity)[0];
    if (speakerId != null) state.activeFaceId = speakerId;
    else if (talking && (!lock || !faces.some((f) => f.speakerScore > 0))) state.activeFaceId = talking.id;
    const anchor = placed.find((f) => f.id === state.activeFaceId)
      ?? [...placed].sort((a, b) => b.width * b.height - a.width * a.height)[0]
      ?? null;
    state.activeFaceId = anchor ? anchor.id : null;
    state.faceCount = faces.length;
    setScene({ faces: placed, anchorId: state.activeFaceId, lockedId: speakerId, talkingId: talking?.id ?? null });
  }, []);

  // ---------- captions ----------

  // Quiet speech is shown smaller, loud speech larger, judged against how loud the voice usually is
  const loudness = (): Loudness => {
    const { speechAvg, speechBase } = live.current;
    if (!speechBase) return '';
    const ratio = speechAvg / speechBase;
    return ratio < 0.65 ? 'soft' : ratio > 1.5 ? 'loud' : '';
  };

  const showUtterance = useCallback((utterance: Utterance) => {
    const state = live.current;
    const key = state.session + '-' + utterance.id;
    // The label follows the speaker while the sentence is still coming in, then stays
    if (!utterance.final || !state.speakerOf.has(key)) state.speakerOf.set(key, state.activeFaceId);
    const labelled = state.lockOn && state.faceCount > 1;
    const who = labelled ? state.speakerOf.get(key) ?? null : null;

    setCaption({
      text: recentWords(utterance.text),
      who,
      final: utterance.final,
      loudness: state.lockOn ? loudness() : '',
    });
    setCaptionShown(true);
    clearTimeout(state.hideTimer);
    if (utterance.final) state.hideTimer = window.setTimeout(() => setCaptionShown(false), CAPTION_LINGER_MS);

    setLines((previous) => {
      const at = previous.findIndex((line) => line.key === key);
      const line: Line = {
        key,
        time: at >= 0 ? previous[at].time : new Date().toLocaleTimeString(),
        who: who ?? (at >= 0 ? previous[at].who : null),
        text: utterance.text,
        final: utterance.final,
      };
      if (at >= 0) return previous.map((old, i) => (i === at ? line : old));
      return [...previous, line].slice(-MAX_LINES);
    });
  }, []);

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
    state.activeFaceId = null;
    state.faceCount = 0;
    if (videoRef.current) videoRef.current.srcObject = null;
    if (levelRef.current) levelRef.current.style.width = '0';
    setScene(EMPTY_SCENE);
    setCaptionShown(false);
    setSpeech(null);
    setLines((previous) => previous.map((line) => (line.final ? line : { ...line, final: true })));
    setRunning(false);
    setStarting(false);
  }, []);

  const start = useCallback(async (camera: Facing) => {
    const state = live.current;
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
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (err) {
      setError('Could not open the camera and microphone: ' + (err as Error).message);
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
    state.running = true;
    state.session++;
    state.speechAvg = state.speechBase = 0;
    // Only a camera that faces the user is shown mirrored
    state.mirror = stream.getVideoTracks()[0]?.getSettings().facingMode !== 'environment';
    setMirror(state.mirror);
    if (video.videoWidth) setAspect(video.videoWidth / video.videoHeight);

    const tracker = new FaceTracker({ fusion: new SpeakerFusion() });
    const detector = state.detector;

    // Microphone loudness: the level meter, the speaker lock and the caption style
    state.stops.push(startMicLevel(stream, (rms) => {
      if (levelRef.current) levelRef.current.style.width = Math.min(100, rms * 500) + '%';
      tracker.pushAudioLevel(rms, performance.now() / 1000);
      if (rms > 0.01) {
        state.speechAvg = state.speechAvg ? state.speechAvg * 0.9 + rms * 0.1 : rms;
        state.speechBase = state.speechBase ? state.speechBase * 0.995 + rms * 0.005 : rms;
      }
    }));

    // Face tracking, on this device
    let frame = 0, lastDetect = 0;
    const tick = () => {
      if (!state.running) return;
      const now = performance.now();
      if (video.readyState >= 2 && video.videoWidth && now - lastDetect >= DETECT_EVERY_MS) {
        lastDetect = now;
        try {
          showFaces(tracker.update(detector.detect(video, now), now / 1000), tracker.activeSpeakerId);
        } catch {
          // A frame that cannot be read is skipped
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    state.stops.push(() => cancelAnimationFrame(frame));

    if (speechSupported) state.stops.push(startSpeech(showUtterance, setSpeech));

    // Keep the screen on while captioning, where the device allows it
    try { state.wakeLock = await (navigator as any).wakeLock?.request('screen'); } catch { /* not allowed */ }

    setRunning(true);
    setStarting(false);
  }, [showFaces, showUtterance]);

  useEffect(() => stop, [stop]);

  const flipCamera = () => {
    const next: Facing = facing === 'user' ? 'environment' : 'user';
    setFacing(next);
    save('camera', next);
    if (running) {
      stop();
      void start(next);
    }
  };

  // ---------- layout ----------

  // The video area is the largest box of the camera's shape that fits the space
  useEffect(() => {
    const wrap = wrapRef.current!;
    const observer = new ResizeObserver(() => setBox({ width: wrap.clientWidth, height: wrap.clientHeight }));
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);
  const stageW = Math.min(box.width, box.height * aspect);
  const stageH = stageW / aspect;

  // Put the caption right under the speaker's face, kept inside the picture
  useLayoutEffect(() => {
    const el = captionRef.current;
    if (!el) return;
    const anchor = scene.faces.find((f) => f.id === scene.anchorId);
    const w = el.offsetWidth, h = el.offsetHeight, margin = 10;
    let x: number, y: number;
    if (anchor) {
      x = (anchor.left + anchor.width / 2) * stageW - w / 2;
      y = (anchor.y + anchor.height) * stageH + 12;
    } else {
      // No face in view: sit at the bottom like ordinary subtitles
      x = (stageW - w) / 2;
      y = stageH - h - 28;
    }
    x = Math.max(margin, Math.min(x, stageW - w - margin));
    y = Math.max(margin, Math.min(y, stageH - h - margin));
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }, [scene, caption, captionShown, captionSize, stageW, stageH]);

  useEffect(() => {
    const el = transcriptRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  // ---------- install ----------

  useEffect(() => {
    const offer = (event: Event) => { event.preventDefault(); setInstallPrompt(event); };
    const done = () => setInstallPrompt(null);
    window.addEventListener('beforeinstallprompt', offer);
    window.addEventListener('appinstalled', done);
    return () => {
      window.removeEventListener('beforeinstallprompt', offer);
      window.removeEventListener('appinstalled', done);
    };
  }, []);

  const install = async () => {
    await installPrompt.prompt();
    setInstallPrompt(null);
  };

  // ---------- view ----------

  const multi = lockOn && scene.faces.length > 1;
  const status = !running ? '' : !speechSupported ? 'Face tracking only' : speech ? SPEECH_TEXT[speech] : '';
  const statusBad = speech === 'blocked' || speech === 'offline' || speech === 'error';

  return (
    <div className="app" style={{ '--caption-size': captionSize + 'px' } as CSSProperties}>
      <header className="top">
        <h1>ARCS</h1>
        <p className="tagline">Live captions</p>
        <span className="grow" />
        {running && status && <span className={'status' + (statusBad ? ' bad' : '')}>{status}</span>}
        {installPrompt && <button className="btn primary" onClick={install}>Install app</button>}
        <button className="btn" aria-expanded={showSettings} onClick={() => setShowSettings(!showSettings)}>
          Settings
        </button>
      </header>

      {showSettings && (
        <section className="settings" aria-label="Settings">
          <div className="row">
            <span>Caption size</span>
            <div className="segmented">
              {SIZES.map(([label, size]) => (
                <button key={size} aria-pressed={captionSize === size}
                  onClick={() => { setCaptionSize(size); save('captionSize', size); }}>{label}</button>
              ))}
            </div>
          </div>
          <div className="row">
            <span>Speaker lock</span>
            <div className="segmented">
              {[false, true].map((on) => (
                <button key={String(on)} aria-pressed={lockOn === on}
                  onClick={() => { setLockOn(on); save('speakerLock', on); }}>{on ? 'On' : 'Off'}</button>
              ))}
            </div>
          </div>
          <p className="hint">With several people in view, speaker lock gives the caption to the person whose
            lips match the sound, so a listener who nods or chews does not steal it.</p>
          <p className="hint">Video is processed on this device and never sent anywhere. Speech is turned into
            text by your browser's speech service (Google in Chrome), which needs internet.</p>
          {isIos && !isInstalled() && (
            <p className="hint">To install on iPhone or iPad: tap Share, then Add to Home Screen.</p>
          )}
        </section>
      )}

      <main className="main">
        <section className="viewer">
          <div className="stage-wrap" ref={wrapRef}>
            <div className={'stage' + (multi ? ' multi' : '')} style={{ width: stageW, height: stageH }}>
              <video ref={videoRef} className={mirror ? 'mirror' : ''} autoPlay muted playsInline
                onLoadedMetadata={(event) => {
                  const video = event.currentTarget;
                  if (video.videoWidth) setAspect(video.videoWidth / video.videoHeight);
                }} />
              {scene.faces.map((face) => (
                <div key={face.id}
                  className={'face' + (face.id === scene.talkingId ? ' speaking' : '')
                    + (face.id === scene.lockedId ? ' locked' : '')}
                  style={{
                    '--c': colourOf(face.id),
                    '--score': Math.round(face.speakerScore * 100) + '%',
                    left: face.left * 100 + '%',
                    top: face.y * 100 + '%',
                    width: face.width * 100 + '%',
                    height: face.height * 100 + '%',
                  } as CSSProperties}>
                  <span className="tag">{nameOf(face.id)}</span>
                  <i className="bar" />
                </div>
              ))}
              <div ref={captionRef} aria-hidden="true"
                className={'caption' + (captionShown && caption ? ' show' : '')
                  + (caption && !caption.final ? ' interim' : '')
                  + (caption?.who != null ? ' named' : '')
                  + (caption?.loudness ? ' ' + caption.loudness : '')}
                style={caption?.who != null ? ({ '--c': colourOf(caption.who) } as CSSProperties) : undefined}>
                {caption?.who != null && <span className="who">{nameOf(caption.who)}</span>}
                {caption?.text}
              </div>
            </div>

            {!running && (
              <div className="intro">
                <h2>Live captions that follow the speaker</h2>
                <p>ARCS listens to the conversation, turns speech into text, and places the captions right
                  below the face of the person talking.</p>
                <button className="btn primary big" disabled={starting} onClick={() => start(facing)}>
                  {starting ? 'Starting…' : 'Start captioning'}
                </button>
                {!speechSupported && (
                  <p className="note">This browser has no built-in speech recognition, so only face tracking
                    will run. For captions, use Chrome or Edge.</p>
                )}
                <p className="error" role="alert">{error}</p>
              </div>
            )}
          </div>

          <div className="bar-bottom">
            <span className="mic">Mic</span>
            <div className="meter"><div ref={levelRef} /></div>
            <span className="grow" />
            <button className="btn" onClick={flipCamera} disabled={starting}
              title="Switch between the front and back camera">Flip camera</button>
            <button className="btn only-narrow" aria-expanded={showTranscript}
              onClick={() => setShowTranscript(!showTranscript)}>Transcript</button>
            {running && <button className="btn danger" onClick={stop}>Stop</button>}
          </div>
        </section>

        <aside className={'side' + (showTranscript ? ' open' : '')}>
          <header>
            <h2>Transcript</h2>
            <button className="btn" onClick={() => { setLines([]); live.current.speakerOf.clear(); }}>Clear</button>
            <button className="btn only-narrow" onClick={() => setShowTranscript(false)}>Close</button>
          </header>
          <div className="lines" ref={transcriptRef} aria-live="polite">
            {lines.length === 0 && (
              <p className="empty">Everything that is said will be kept here, so nothing is missed if you
                look away.</p>
            )}
            {lines.map((line) => (
              <div key={line.key} className={'line' + (line.final ? '' : ' interim')}>
                <time>{line.time}</time>
                {line.who != null && (
                  <b className="who" style={{ '--c': colourOf(line.who) } as CSSProperties}>{nameOf(line.who)}</b>
                )}
                <span>{line.text}</span>
              </div>
            ))}
          </div>
        </aside>
      </main>
    </div>
  );
}
