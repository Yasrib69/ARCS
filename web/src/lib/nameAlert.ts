// Finds the listener's name in the captions, so the app can get their attention.
// Speech recognition often spells a name differently from the way the person does
// ("Ishaq" may come out as "Isaac"), so several spellings can be listed, separated by commas.
// This has no browser dependencies and can be tested with plain text.

/** "Ishaq, Isaac ,ishak" becomes ["Ishaq", "Isaac", "ishak"]. Blank entries are dropped. */
export function parseNames(input: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of input.split(/[,;\n]/)) {
    const name = part.trim().replace(/\s+/g, ' ');
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      names.push(name);
    }
  }
  return names;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One pattern for all the names: whole words only, any capitals, longest name first. */
function pattern(names: string[]): RegExp | null {
  if (!names.length) return null;
  const alternatives = [...names].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
  // "Sam" must not match inside "Samuel" or "Sampling"; letters and digits in any language count as part of a word
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, 'giu');
}

/** True when any of the names is said in `text`. */
export function findName(text: string, names: string[]): boolean {
  const regex = pattern(names);
  return regex !== null && regex.test(text);
}

export interface Piece {
  text: string;
  /** True for the pieces that are the name */
  match: boolean;
}

/** Cuts `text` into pieces so the names in it can be highlighted. The pieces join back into `text`. */
export function splitByNames(text: string, names: string[]): Piece[] {
  const regex = pattern(names);
  if (!regex) return [{ text, match: false }];
  const pieces: Piece[] = [];
  let last = 0;
  for (const found of text.matchAll(regex)) {
    const start = found.index ?? 0;
    if (start > last) pieces.push({ text: text.slice(last, start), match: false });
    pieces.push({ text: found[0], match: true });
    last = start + found[0].length;
  }
  if (last < text.length) pieces.push({ text: text.slice(last), match: false });
  return pieces.length ? pieces : [{ text, match: false }];
}
