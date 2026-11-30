import { describe, expect, it } from 'vitest';
import { findName, parseNames, splitByNames } from './nameAlert';

describe('parseNames', () => {
  it('splits on commas, trims, and drops blanks and repeats', () => {
    expect(parseNames(' Ishaq, Isaac ,,ishak; ISHAQ ')).toEqual(['Ishaq', 'Isaac', 'ishak']);
  });

  it('gives nothing for empty input', () => {
    expect(parseNames('')).toEqual([]);
    expect(parseNames(' , ; ')).toEqual([]);
  });
});

describe('findName', () => {
  const names = ['Ishaq', 'Isaac'];

  it('finds a name whatever the capitals, and any of the spellings', () => {
    expect(findName('Ishaq, can you answer that?', names)).toBe(true);
    expect(findName('so what do you think isaac', names)).toBe(true);
    expect(findName('ISHAQ', names)).toBe(true);
  });

  it('only matches whole words', () => {
    expect(findName('Isaacson wrote a biography', names)).toBe(false);
    expect(findName('the Ishaqi family', names)).toBe(false);
    expect(findName('Sam', ['Sam']) && findName('Samuel spoke', ['Sam'])).toBe(false);
  });

  it('matches next to punctuation', () => {
    expect(findName('Thanks, Ishaq.', names)).toBe(true);
    expect(findName('(Ishaq)', names)).toBe(true);
    expect(findName("Ishaq's turn", names)).toBe(true);
  });

  it('works with names in other scripts', () => {
    expect(findName('يا إسحاق تفضل', ['إسحاق'])).toBe(true);
    expect(findName('إسحاقي', ['إسحاق'])).toBe(false);
  });

  it('treats special characters in a name as plain text', () => {
    expect(findName('hello a.b', ['a.b'])).toBe(true);
    expect(findName('hello axb', ['a.b'])).toBe(false);
    expect(findName('anything', ['(', '*'])).toBe(false);
  });

  it('never matches when there are no names or no text', () => {
    expect(findName('Ishaq', [])).toBe(false);
    expect(findName('', names)).toBe(false);
  });
});

describe('splitByNames', () => {
  it('marks the name and keeps every other character', () => {
    const pieces = splitByNames('Okay Ishaq, your turn. Ishaq?', ['Ishaq']);
    expect(pieces.map((p) => p.text).join('')).toBe('Okay Ishaq, your turn. Ishaq?');
    expect(pieces.filter((p) => p.match).map((p) => p.text)).toEqual(['Ishaq', 'Ishaq']);
  });

  it('returns the whole text unmarked when nothing matches', () => {
    expect(splitByNames('Nothing here', ['Ishaq'])).toEqual([{ text: 'Nothing here', match: false }]);
    expect(splitByNames('Nothing here', [])).toEqual([{ text: 'Nothing here', match: false }]);
  });

  it('keeps the capitals as spoken', () => {
    expect(splitByNames('hey ISAAC', ['Isaac'])).toEqual([
      { text: 'hey ', match: false },
      { text: 'ISAAC', match: true },
    ]);
  });
});
