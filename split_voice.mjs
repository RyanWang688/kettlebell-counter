// Split a mastered voice pack at MP3 frame boundaries, without re-encoding.
// node split_voice.mjs audio/zh.json audio/zh.mp3 dist/audio
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const RATE = 24000;
const SAMPLES = 576;
const COUNTS_PER_PART = 50;
// Earlier frames prime the bit reservoir and the overlapping transform.
const PREROLL = 4;
const BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

function frameLength(data, at) {
  // MPEG-2 Layer III, 24 kHz mono, as written by the mastering scripts.
  if (data[at] !== 0xff || (data[at + 1] & 0xfe) !== 0xf2 || (data[at + 2] >> 2 & 3) !== 1) {
    throw new Error('Unexpected MP3 frame at ' + at);
  }
  return 3 * BITRATES[data[at + 2] >> 4] + (data[at + 2] >> 1 & 1);
}

function crc16(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? crc >> 1 ^ 0xa001 : crc >> 1;
  }
  return crc;
}

export function splitVoice(index, data) {
  const frames = [];
  for (let at = 0; at < data.length;) {
    const length = frameLength(data, at);
    frames.push([at, length]);
    at += length;
  }
  const [, infoLength] = frames.shift();
  const info = data.subarray(0, infoLength);
  const tag = info.indexOf('Info');
  const lame = info.indexOf('LAME');
  if (tag < 0 || lame < 0) throw new Error('Missing encoder delay header');
  const delay = info[lame + 21] << 4 | info[lame + 22] >> 4;

  const groups = new Map();
  for (const key of Object.keys(index)) {
    const id = /^\d+$/.test(key) ? String(Math.ceil(Number(key) / COUNTS_PER_PART)) : 'cues';
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(key);
  }
  return [...groups].map(([id, keys]) => {
    const start = Math.min(...keys.map(key => index[key][0]));
    const end = Math.max(...keys.map(key => index[key][0] + index[key][1]));
    const first = Math.max(0, Math.floor(start * RATE / SAMPLES) - PREROLL);
    const last = Math.min(frames.length, Math.ceil((end * RATE + delay + 529) / SAMPLES) + 2);
    const used = frames.slice(first, last);
    const body = data.subarray(used[0][0], used.at(-1)[0] + used.at(-1)[1]);
    // Keep the encoder delay so that every decoder trims a part exactly
    // like the original file, and describe the new length.
    const header = Buffer.from(info);
    header.writeUInt32BE(used.length, tag + 8);
    header.writeUInt32BE(header.length + body.length, tag + 12);
    for (let i = 0; i < 100; i++) header[tag + 16 + i] = Math.floor(i * 256 / 100);
    header[lame + 22] = delay << 4 & 0xf0 | SAMPLES >> 8;
    header[lame + 23] = SAMPLES & 0xff;
    header.writeUInt32BE(header.length + body.length, lame + 28);
    header.writeUInt16BE(crc16(body), lame + 32);
    header.writeUInt16BE(crc16(header.subarray(0, lame + 34)), lame + 34);
    return { id, keys, start: first * SAMPLES / RATE, bytes: Buffer.concat([header, body]) };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [indexPath, audioPath, dest] = process.argv.slice(2);
  const name = basename(audioPath, '.mp3');
  const parts = splitVoice(JSON.parse(readFileSync(indexPath)), readFileSync(audioPath));
  mkdirSync(dest, { recursive: true });
  const manifest = { size: COUNTS_PER_PART, parts: {} };
  for (const { id, start, bytes } of parts) {
    writeFileSync(join(dest, `${name}-${id}.mp3`), bytes);
    manifest.parts[id] = start;
    console.log(name, id, bytes.length);
  }
  writeFileSync(join(dest, `${name}-parts.json`), JSON.stringify(manifest));
}
