import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A stand-in for the browser's speech recognition that records how it was started
class FakeRecognition {
  static instances: FakeRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = '';
  onstart: (() => void) | null = null;
  onresult: ((event: any) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  starts: unknown[][] = [];
  constructor() { FakeRecognition.instances.push(this); }
  start(...args: unknown[]) { this.starts.push(args); }
  abort() {}
}

async function load() {
  vi.resetModules();
  (globalThis as any).window = { SpeechRecognition: FakeRecognition };
  return import('./speech');
}

beforeEach(() => { FakeRecognition.instances = []; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); delete (globalThis as any).window; });

describe('startSpeech and the microphone track', () => {
  it('starts exactly as before when no track is given', async () => {
    const { startSpeech } = await load();
    const stop = startSpeech(() => {}, () => {});
    const recog = FakeRecognition.instances[0];
    expect(recog.starts).toEqual([[]]); // start() with no argument
    stop();
  });

  it('hands the given microphone track to the recognition', async () => {
    const { startSpeech } = await load();
    const track = { kind: 'audio' } as unknown as MediaStreamTrack;
    const stop = startSpeech(() => {}, () => {}, 'en-US', track);
    expect(FakeRecognition.instances[0].starts).toEqual([[track]]);
    stop();
  });

  it('keeps using the same track when the recognition restarts itself', async () => {
    const { startSpeech } = await load();
    const track = { kind: 'audio' } as unknown as MediaStreamTrack;
    const stop = startSpeech(() => {}, () => {}, 'en-US', track);
    const recog = FakeRecognition.instances[0];
    recog.onend?.();             // the browser stops listening after a pause
    vi.advanceTimersByTime(10);
    expect(recog.starts).toEqual([[track], [track]]);
    stop();
  });

  it('still reports captions', async () => {
    const { startSpeech } = await load();
    const heard: unknown[] = [];
    const stop = startSpeech((u) => heard.push(u), () => {});
    const recog = FakeRecognition.instances[0];
    recog.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'hello there' }], { isFinal: true })] });
    expect(heard).toEqual([{ id: 0, text: 'hello there', final: true }]);
    stop();
  });
});

describe('startSpeech keeps going over a long talk', () => {
  it('renews a long session at a pause', async () => {
    const { startSpeech } = await load();
    const recog0 = () => FakeRecognition.instances[0];
    let aborted = 0;
    const stop = startSpeech(() => {}, () => {});
    recog0().abort = () => { aborted++; };
    recog0().onstart?.();
    vi.advanceTimersByTime(44000);
    expect(aborted).toBe(0);
    vi.advanceTimersByTime(3000);
    expect(aborted).toBe(1);
    stop();
  });

  it('does not cut in while words are still coming', async () => {
    const { startSpeech } = await load();
    let aborted = 0;
    const stop = startSpeech(() => {}, () => {});
    const recog = FakeRecognition.instances[0];
    recog.abort = () => { aborted++; };
    recog.onstart?.();
    for (let t = 0; t < 60; t++) {
      vi.advanceTimersByTime(1000);
      recog.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'word' }], { isFinal: false })] });
    }
    expect(aborted).toBe(0);
    stop();
  });

  it('restarts a recognition that hears loud sound but gives no captions', async () => {
    const { startSpeech } = await load();
    let aborted = 0;
    const stop = startSpeech(() => {}, () => {}, 'en-US', undefined, { isLoud: () => true });
    const recog = FakeRecognition.instances[0];
    recog.abort = () => { aborted++; };
    recog.onstart?.();
    vi.advanceTimersByTime(7000);
    expect(aborted).toBe(0);
    vi.advanceTimersByTime(2000);
    expect(aborted).toBe(1);
    stop();
  });

  it('starts again by itself when the browser never reports the end', async () => {
    const { startSpeech } = await load();
    const stop = startSpeech(() => {}, () => {}, 'en-US', undefined, { isLoud: () => true });
    const recog = FakeRecognition.instances[0];
    recog.onstart?.();
    vi.advanceTimersByTime(9000);
    expect(recog.starts.length).toBe(1);
    vi.advanceTimersByTime(2500);
    expect(recog.starts.length).toBe(2);
    stop();
  });

  it('slows down when sessions end at once again and again', async () => {
    const { startSpeech } = await load();
    const stop = startSpeech(() => {}, () => {});
    const recog = FakeRecognition.instances[0];
    for (let i = 0; i < 6; i++) { recog.onstart?.(); recog.onend?.(); vi.advanceTimersByTime(10); }
    expect(recog.starts.length).toBeLessThan(6);
    stop();
  });
});
