// Turns the transcript into plain text to save or copy.
// The formatting has no browser dependencies, so it can be tested with plain values.

export interface ExportLine {
  time: string;
  text: string;
}

const two = (n: number) => String(n).padStart(2, '0');

/** The transcript as text: a heading with the date, then one line per sentence with its time. */
export function formatTranscript(lines: ExportLine[], when: Date = new Date()): string {
  const kept = lines.filter((line) => line.text.trim());
  const date = when.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const body = kept.map((line) => `[${line.time}] ${line.text.trim()}`);
  return ['ARCS live captions transcript', date, '', ...body, '', `${kept.length} ${kept.length === 1 ? 'line' : 'lines'}`, ''].join('\n');
}

/** A file name that sorts by date and never clashes, for example arcs-transcript-2026-11-30-0105.txt */
export function transcriptFileName(when: Date = new Date()): string {
  const day = `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}`;
  return `arcs-transcript-${day}-${two(when.getHours())}${two(when.getMinutes())}.txt`;
}

/** Hands `text` to the person as a file download. */
export function saveTextFile(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Released after the browser has started the download
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Puts `text` on the clipboard. Returns false when the browser does not allow it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers and some embedded views: fall back to selecting a hidden box
    const box = document.createElement('textarea');
    box.value = text;
    box.style.position = 'fixed';
    box.style.opacity = '0';
    document.body.append(box);
    box.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* not allowed */ }
    box.remove();
    return ok;
  }
}
