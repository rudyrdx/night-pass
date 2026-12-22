/** Minimal WAV reading and writing (PCM 16/24/32 and float 32). */

export interface WavData {
  sampleRate: number;
  channels: Float32Array[];
}

export function parseWav(buf: ArrayBuffer): WavData {
  const v = new DataView(buf);
  const tag = (o: number): string => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (buf.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let format = 1, nCh = 1, sampleRate = 48000, bits = 16;
  let p = 12;
  while (p + 8 <= buf.byteLength) {
    const id = tag(p);
    const size = v.getUint32(p + 4, true);
    const body = p + 8;
    if (id === 'fmt ') {
      format = v.getUint16(body, true);
      nCh = v.getUint16(body + 2, true);
      sampleRate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 26) format = v.getUint16(body + 24, true);
    } else if (id === 'data') {
      const bytes = bits / 8;
      const frames = Math.floor(Math.min(size, buf.byteLength - body) / (bytes * nCh));
      const channels = Array.from({ length: nCh }, () => new Float32Array(frames));
      let o = body;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < nCh; c++, o += bytes) {
          let x: number;
          if (format === 3 && bits === 32) x = v.getFloat32(o, true);
          else if (bits === 16) x = v.getInt16(o, true) / 32768;
          else if (bits === 24) x = ((v.getUint8(o) | (v.getUint8(o + 1) << 8) | (v.getInt8(o + 2) << 16)) as number) / 8388608;
          else if (bits === 32) x = v.getInt32(o, true) / 2147483648;
          else throw new Error(`unsupported WAV: format ${format}, ${bits} bit`);
          channels[c]![i] = x;
        }
      }
      return { sampleRate, channels };
    }
    p = body + size + (size & 1);
  }
  throw new Error('WAV has no data chunk');
}

export function encodeWav16(channels: readonly Float32Array[], sampleRate: number): ArrayBuffer {
  const nCh = channels.length;
  const n = channels[0]?.length ?? 0;
  const buf = new ArrayBuffer(44 + n * nCh * 2);
  const v = new DataView(buf);
  const put = (o: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  put(0, 'RIFF');
  v.setUint32(4, 36 + n * nCh * 2, true);
  put(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, nCh, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * nCh * 2, true);
  v.setUint16(32, nCh * 2, true);
  v.setUint16(34, 16, true);
  put(36, 'data');
  v.setUint32(40, n * nCh * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nCh; c++, o += 2) {
      const x = channels[c]![i]!;
      v.setInt16(o, Math.max(-32768, Math.min(32767, Math.round(x * 32767))), true);
    }
  }
  return buf;
}
