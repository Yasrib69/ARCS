import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CloseIcon, FlipIcon, LockIcon, Logo, MicIcon, SettingsIcon, StopIcon, TranscriptIcon } from './icons';
import { startMicLevel } from './lib/audio';
import { createDetector, type Detector } from './lib/detector';
import { type Face, FaceTracker } from './lib/faceTracker';
import { DelayMeter, type DelayStats, TARGET_MS } from './lib/delayMeter';
import { SpeakerFusion } from './lib/speakerFusion';
import { speechSupported, type SpeechState, startSpeech, type Utterance } from './lib/speech';

const DETECT_EVERY_MS = 50;      // face tracking runs at most 20 times a second
const CAPTION_LINGER_MS = 4000;  // how long a finished caption stays on screen
const CAPTION_MAX_CHARS = 110;   // longer captions show only their most recent words
const MAX_LINES = 500;           // transcript lines kept
const SIZES = [['S', 18], ['M', 24], ['L', 34]] as const;

type Facing = 'user' | 'environment';
type Position = 'face' | 'bottom';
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

const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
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
  const [captionSize, setCaptionSize] = useState(() => load('captionSize', 24));
  const [position, setPosition] = useState<Position>(() => load<Position>('captionPosition', 'face'));
  const [showDelay, setShowDelay] = useState(() => load('showDelay', false));
  const [facing, setFacing] = useState<Facing>(() => load<Facing>('camera', 'user'));
  const [showTranscript, setShowTranscript] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [paused, setPaused] = useState(false);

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
    wakeLock: null as { release(): Promise<void> } | null,
    speechStop: null as (() => void) | null,
  });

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

  const showUtterance = useCallback((utterance: Utterance) => {
    const state = live.current;
    const key = state.session + '-' + utterance.id;

    setCaption({ text: recentWords(utterance.text), final: utterance.final });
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
    state.speakerId = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    if (levelRef.current) levelRef.current.style.width = '0';
    setScene(EMPTY_SCENE);
    setCaptionShown(false);
    setSpeech(null);
    setLines((previous) => previous.map((line) => (line.final ? line : { ...line, final: true })));
    setRunning(false);
    setPaused(false);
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
        audio: /Android/i.test(navigator.userAgent)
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

    if (speechSupported) {
      state.speechStop = startSpeech(showUtterance, setSpeech);
      state.stops.push(() => { state.speechStop?.(); state.speechStop = null; });
    }

    // Keep the screen on while captioning, where the device allows it
    try { state.wakeLock = await (navigator as any).wakeLock?.request('screen'); } catch { /* not allowed */ }

    setRunning(true);
    setStarting(false);
  }, [showFaces, showUtterance]);

  useEffect(() => stop, [stop]);

  // While developing, lets faces, sound and speech be fed in by hand where there is no camera
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as any).__arcs = {
      faces: showFaces,
      say: showUtterance,
      level: (rms: number) => live.current.delay.audioLevel(rms, performance.now()),
      run: () => { live.current.session++; live.current.delay = new DelayMeter(); setDelay(null); setRunning(true); },
    };
  }, [showFaces, showUtterance]);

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
      state.speechStop = startSpeech(showUtterance, setSpeech);
    }
    setPaused(next);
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

  // The caption sits under the speaker's face when that is wanted and the face is in view;
  // otherwise it sits along the bottom like ordinary subtitles
  const speakerFace = position === 'face' ? scene.faces.find((f) => f.id === scene.speakerId) : undefined;

  useLayoutEffect(() => {
    const el = captionRef.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight, margin = 10;
    let x = (stageW - w) / 2, y = stageH - h - 24;
    if (speakerFace) {
      x = (speakerFace.left + speakerFace.width / 2) * stageW - w / 2;
      y = (speakerFace.y + speakerFace.height) * stageH + 14;
    }
    x = Math.max(margin, Math.min(x, stageW - w - margin));
    y = Math.max(margin, Math.min(y, stageH - h - margin));
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }, [speakerFace, caption, captionShown, captionSize, stageW, stageH]);

  useEffect(() => {
    const el = transcriptRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  // ---------- view ----------

  const status = !running ? '' : paused ? 'Paused' : !speechSupported ? 'Face tracking only' : speech ? SPEECH_TEXT[speech] : '';
  const statusBad = speech === 'blocked' || speech === 'offline' || speech === 'error';
  

  return (
    <div className="app" style={{ '--caption-size': captionSize + 'px' } as CSSProperties}>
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
            <div className={'stage' + (running ? ' on' : '')} style={{ width: stageW, height: stageH }}>
              <video ref={videoRef} className={mirror ? 'mirror' : ''} autoPlay muted playsInline
                onLoadedMetadata={(event) => {
                  const video = event.currentTarget;
                  if (video.videoWidth) setAspect(video.videoWidth / video.videoHeight);
                }} />
              {scene.faces.map((face) => (
                <div key={face.id} className={'face' + (face.id === scene.speakerId ? ' speaker' : '')}
                  style={{
                    left: face.left * 100 + '%',
                    top: face.y * 100 + '%',
                    width: face.width * 100 + '%',
                    height: face.height * 100 + '%',
                  }} />
              ))}
              <div ref={captionRef} aria-hidden="true"
                className={'caption' + (captionShown && caption ? ' show' : '')
                  + (caption && !caption.final ? ' interim' : '')}>
                {caption?.text}
              </div>
              {running && (
                <button className="btn danger stop-btn" onClick={stop}>
                  <StopIcon /> Stop
                </button>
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
              <div className="mic" title="Microphone level"><MicIcon /><div className="meter"><div ref={levelRef} /></div></div>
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
              <div key={line.key} className={'line' + (line.final ? '' : ' interim')}>
                <div className="meta"><time>{line.time}</time></div>
                <span>{line.text}</span>
              </div>
            ))}
          </div>
        </aside>
      </main>
    </div>
  );
}
