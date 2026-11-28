import { describe, expect, it } from 'vitest';
import { DelayMeter } from './delayMeter';

/** Feeds loudness readings every 50 ms from `from` up to (not including) `to`. */
function feed(meter: DelayMeter, rms: number, from: number, to: number) {
  for (let t = from; t < to; t += 50) meter.audioLevel(rms, t);
}

describe('DelayMeter', () => {
  it('measures from the start of speech to the first caption', () => {
    const meter = new DelayMeter();
    feed(meter, 0.001, 0, 1000);
    feed(meter, 0.1, 1000, 1700);
    expect(meter.awaitingCaption('a')).toBe(true);
    expect(meter.captionShown('a', 1700)).toEqual({ lastMs: 700, meanMs: 700, count: 1 });
  });

  it('counts each sentence once, however often its caption is updated', () => {
    const meter = new DelayMeter();
    feed(meter, 0.001, 0, 1000);
    feed(meter, 0.1, 1000, 1500);
    meter.captionShown('a', 1500);
    expect(meter.awaitingCaption('a')).toBe(false);
    expect(meter.captionShown('a', 1800)).toBeNull();
  });

  it('does not measure a sentence that follows without a pause', () => {
    const meter = new DelayMeter();
    feed(meter, 0.001, 0, 1000);
    feed(meter, 0.1, 1000, 1500);
    meter.captionShown('a', 1500);
    feed(meter, 0.1, 1500, 2500);
    expect(meter.awaitingCaption('b')).toBe(false);
    expect(meter.captionShown('b', 2500)).toBeNull();
  });

  it('averages over the measurements', () => {
    const meter = new DelayMeter();
    feed(meter, 0.001, 0, 1000);
    feed(meter, 0.1, 1000, 1400);
    meter.captionShown('a', 1400);
    feed(meter, 0.001, 1400, 2400);
    feed(meter, 0.1, 2400, 3200);
    expect(meter.captionShown('b', 3200)).toEqual({ lastMs: 800, meanMs: 600, count: 2 });
  });

  it('ignores a caption that comes with no speech heard', () => {
    const meter = new DelayMeter();
    feed(meter, 0.001, 0, 2000);
    expect(meter.awaitingCaption('a')).toBe(false);
    expect(meter.captionShown('a', 2000)).toBeNull();
  });
});
