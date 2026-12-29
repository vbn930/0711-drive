import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

/** Read Chrome's traceEvents-first envelope or a bare array of event objects.
 * The scan holds at most one event and one input chunk, even for compact JSON.
 * Chrome's optional metadata after the traceEvents array is not needed.
 */
export async function* readTraceEvents(file, { highWaterMark = 256 * 1024 } = {}) {
  const source = fs.createReadStream(file, {highWaterMark});
  const gzip = file.endsWith('.gz') ? createGunzip() : null;
  const completion = gzip ? pipeline(source, gzip).then(() => null, error => error) : null;
  const stream = (gzip ?? source).setEncoding('utf8');
  try {
    yield* parseTraceEvents(stream.iterator({destroyOnReturn:false}));
    // Drain optional metadata and check the gzip trailer without retaining either.
    for await (const _chunk of stream) { /* drain */ }
    const error = await completion;
    if (error) throw error;
  } finally {
    source.destroy();
    stream.destroy();
    await completion;
  }
}

async function* parseTraceEvents(stream) {
  let header = '', reading = false, depth = 0, quoted = false, escaped = false;
  let pieces = [], separator = false, afterComma = false;
  for await (let chunk of stream) {
    if (!reading) {
      header += chunk;
      const match = /^\s*(?:\{\s*"traceEvents"\s*:\s*)?\[/.exec(header);
      if (!match) {
        if (header.length > 1024) throw new Error('Expected Chrome traceEvents array');
        continue;
      }
      chunk = header.slice(match[0].length);
      header = '';
      reading = true;
    }
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (!depth) {
        if (/\s/.test(c)) continue;
        if (c === ']' && !afterComma) return;
        if (separator && c === ',') {
          separator = false;
          afterComma = true;
          continue;
        }
        if (separator || c !== '{') throw new Error('Expected trace event object');
        start = i;
        depth = 1;
        continue;
      }
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        depth--;
        if (!depth) {
          pieces.push(chunk.slice(start, i + 1));
          const event = JSON.parse(pieces.join(''));
          pieces = [];
          separator = true;
          afterComma = false;
          yield event;
        }
      }
    }
    if (depth) pieces.push(chunk.slice(start));
  }
  throw new Error('Trace ended before the traceEvents array closed');
}
