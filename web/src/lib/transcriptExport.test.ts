import { describe, expect, it } from 'vitest';
import { formatTranscript, transcriptFileName } from './transcriptExport';

describe('formatTranscript', () => {
  const when = new Date(2026, 10, 30, 1, 5);

  it('lists each sentence with its time, under a heading', () => {
    const text = formatTranscript([
      { time: '1:00:01 AM', text: 'Good morning everyone' },
      { time: '1:00:09 AM', text: ' Today we start with captions ' },
    ], when);
    const lines = text.split('\n');
    expect(lines[0]).toBe('ARCS live captions transcript');
    expect(lines).toContain('[1:00:01 AM] Good morning everyone');
    expect(lines).toContain('[1:00:09 AM] Today we start with captions');
    expect(text).toContain('2 lines');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('skips empty lines and says "1 line" in the singular', () => {
    const text = formatTranscript([
      { time: '1:00:01 AM', text: '   ' },
      { time: '1:00:05 AM', text: 'Hello' },
    ], when);
    expect(text).not.toContain('[1:00:01 AM]');
    expect(text).toContain('1 line');
    expect(text).not.toContain('1 lines');
  });

  it('still produces a valid file when nothing was said', () => {
    const text = formatTranscript([], when);
    expect(text).toContain('0 lines');
  });
});

describe('transcriptFileName', () => {
  it('uses the local date and time, padded', () => {
    expect(transcriptFileName(new Date(2026, 10, 30, 1, 5))).toBe('arcs-transcript-2026-11-30-0105.txt');
    expect(transcriptFileName(new Date(2026, 0, 2, 13, 45))).toBe('arcs-transcript-2026-01-02-1345.txt');
  });
});
