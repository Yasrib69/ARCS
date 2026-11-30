import { describe, expect, it } from 'vitest';
import { ShareWatch } from './micShare';

/** Feeds the watch 100 ms readings for `seconds` of sound at loudness `rms`, starting at `from` ms. */
function talk(watch: ShareWatch, seconds: number, rms: number, from = 0): number {
  let now = from;
  for (let i = 0; i < seconds * 10; i++) {
    watch.level(rms, now);
    now += 100;
  }
  return now;
}

describe('ShareWatch', () => {
  it('does not fail at the start', () => {
    expect(new ShareWatch().failed).toBe(false);
  });

  it('fails after several seconds of loud sound with no caption', () => {
    const watch = new ShareWatch(5000);
    talk(watch, 4, 0.1);
    expect(watch.failed).toBe(false);
    talk(watch, 2, 0.1, 4000);
    expect(watch.failed).toBe(true);
  });

  it('does not fail when captions arrive', () => {
    const watch = new ShareWatch(5000);
    talk(watch, 2, 0.1);
    watch.gotCaption();
    talk(watch, 30, 0.1, 2000);
    expect(watch.failed).toBe(false);
  });

  it('ignores a quiet room', () => {
    const watch = new ShareWatch(5000);
    talk(watch, 120, 0.005);
    expect(watch.failed).toBe(false);
  });

  it('only counts the sound that is loud enough, not the pauses between sentences', () => {
    const watch = new ShareWatch(5000);
    let now = 0;
    for (let i = 0; i < 6; i++) {
      now = talk(watch, 0.5, 0.1, now); // half a second of talking
      now = talk(watch, 3, 0.005, now); // then a long quiet gap
    }
    expect(watch.failed).toBe(false); // only 3 s of real sound in 24 s
  });

  it('does not count a long gap between readings as talking', () => {
    const watch = new ShareWatch(5000);
    watch.level(0.1, 0);
    watch.level(0.1, 60000); // the page was frozen for a minute
    expect(watch.failed).toBe(false);
  });
});
