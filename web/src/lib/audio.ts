// Measures how loud the microphone is, for the level meter and the speaker lock.
// Only the loudness is used; the sound itself is not recorded or kept.

const INTERVAL_MS = 50;

/** Calls `onLevel` with the loudness (RMS, 0-1) about 20 times a second. Returns a stop function. */
export function startMicLevel(stream: MediaStream, onLevel: (rms: number) => void): () => void {
  const context = new AudioContext();
  const source = context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);
  void context.resume();

  const samples = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    onLevel(Math.sqrt(sum / samples.length));
  }, INTERVAL_MS);

  return () => {
    clearInterval(timer);
    void context.close();
  };
}
