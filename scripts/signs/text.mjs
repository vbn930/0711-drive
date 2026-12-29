/**
 * Turns research lines into production slots. Only lines with status "read"
 * keep their text; every other line becomes a blank slot with the same style.
 * Bracketed notes in the research text ("[Left blade]", "[S-Bahn icon]") are
 * layout notes, never sign text. Icons and logos are not reproduced.
 */
const NOTE = /\[[^\]]*\]/g;

/** A new physical part (blade, board or panel) starts at this line. */
export function partMarker(raw) {
  const note = /^\s*\[([^\]]*)\]/.exec(raw)?.[1] ?? '';
  const m = /^(left|right|front|rear|upper|top|mid|bottom)[ -]?(side )?(blade|board|panel)/i.exec(note);
  return m ? `${m[1].toLowerCase()}` : null;
}

export function cleanText(raw) {
  // The double-board notes carry the arrow that is painted beside the section header.
  const arrow = /^\[(?:left|right) board:[^\]]*?([←→])\]/i.exec(raw)?.[1];
  let text = raw === '[P+R] [S] STEP' ? 'P+R STEP' : raw.replace(NOTE, ' ');
  text = text.replace(/\s{2,}/g, '  ').trim();
  if (arrow) text = arrow === '←' ? `← ${text}` : `${text} →`;
  return text;
}

/** @returns {{panels: {part: string|null, lines: {style: string, text?: string}[]}[], readLines: number}} */
export function productionPanels(lines) {
  const panels = [{ part: null, lines: [] }];
  let readLines = 0;
  for (const line of lines) {
    const part = partMarker(line.text);
    if (part) {
      if (panels.at(-1).lines.length === 0) panels.at(-1).part = part;
      else panels.push({ part, lines: [] });
    }
    let style = line.style ?? 'body';
    if (/^\[green bar/i.test(line.text) || style === 'emergency_green_bar') style = 'emergency';
    const text = line.status === 'read' ? cleanText(line.text) : '';
    if (text) {
      panels.at(-1).lines.push({ style, text });
      readLines++;
    } else panels.at(-1).lines.push({ style });
  }
  return { panels, readLines };
}
