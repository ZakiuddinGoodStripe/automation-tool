// Our part of a visit's Appointment Note: the block "Follow up: <note>" on its own line(s). Everything else in the note
// was typed by somebody else (or by the booking) and is never changed.

const lf = (s: string) => s.replace(/\r\n?/g, '\n');

/** The block for a note; blank for a blank note. */
export const noteBlock = (note: string | null | undefined): string => (note?.trim() ? `Follow up: ${lf(note.trim())}` : '');

/** As two note texts are compared: line ends, trailing spaces and the ends do not count. */
export const sameNote = (a: string, b: string): boolean => normNote(a) === normNote(b);
const normNote = (s: string) => lf(s).split('\n').map((l) => l.trimEnd()).join('\n').trim();

/** The line where `block` starts in `lines`, on whole lines only; -1 when it is not there. */
function blockAt(lines: string[], block: string): number {
  if (!block) return -1;
  const want = block.split('\n').map((l) => l.trimEnd());
  return lines.findIndex((_, i) => want.every((w, j) => lines[i + j]?.trimEnd() === w));
}

export const hasBlock = (text: string, block: string): boolean => blockAt(lf(text).split('\n'), block) >= 0;

/**
 * The Appointment Note with the new note in it. `written` is what ChartFill wrote last time: its block is replaced where it
 * stands. When it is not there as written (edited in Eyefinity), everything is kept and the new block goes at the end.
 */
export function composeNote(current: string, written: string | null | undefined, next: string | null | undefined): string {
  const text = lf(current);
  const lines = text.split('\n');
  const oldBlock = noteBlock(written);
  const newBlock = noteBlock(next);
  const size = (b: string) => b.split('\n').length;
  const oldAt = blockAt(lines, oldBlock);
  // Already there. (A new block shorter than the old one can be found inside it: then the old one is still to be replaced.)
  if (blockAt(lines, newBlock) >= 0 && (oldAt < 0 || size(newBlock) >= size(oldBlock))) return text;
  if (oldAt >= 0) {
    lines.splice(oldAt, size(oldBlock), ...(newBlock ? newBlock.split('\n') : []));
    return lines.join('\n');
  }
  if (!newBlock) return text;
  if (!text) return newBlock;
  return text.endsWith('\n') ? text + newBlock : `${text}\n${newBlock}`;
}
