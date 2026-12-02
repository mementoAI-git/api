/** A parsed 16-bit PCM WAV file. */
export type PcmWav = {
  sampleRate: number;
  channels: number;
  data: Buffer;
};

const PCM_FORMAT = 1;
const EXTENSIBLE_FORMAT = 0xfffe;
const STREAMING_SIZE = 0xffffffff;

/** Reads a RIFF/WAVE file. PCM16 only. */
export function readWav(file: Buffer): PcmWav {
  if (
    file.length < 12 ||
    file.toString('ascii', 0, 4) !== 'RIFF' ||
    file.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('Not a WAV file');
  }
  let format: {sampleRate: number; channels: number} | null = null;
  let offset = 12;
  while (offset + 8 <= file.length) {
    const id = file.toString('ascii', offset, offset + 4);
    const size = file.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      const audioFormat = file.readUInt16LE(body);
      const bits = file.readUInt16LE(body + 14);
      // Extensible headers carry the real format in the sub-format GUID.
      const realFormat =
        audioFormat === EXTENSIBLE_FORMAT && size >= 26
          ? file.readUInt16LE(body + 24)
          : audioFormat;
      if (realFormat !== PCM_FORMAT || bits !== 16) {
        throw new Error('Only PCM16 WAV files can be joined');
      }
      format = {
        channels: file.readUInt16LE(body + 2),
        sampleRate: file.readUInt32LE(body + 4),
      };
    } else if (id === 'data') {
      if (!format) throw new Error('WAV data before its format');
      // A streamed file may not know its length; the data runs to the end.
      const end =
        size === STREAMING_SIZE || body + size > file.length
          ? file.length
          : body + size;
      return {...format, data: file.subarray(body, end)};
    }
    offset = body + size + (size % 2);
  }
  throw new Error('WAV file has no data');
}

/** Length of a parsed WAV, in seconds. */
export function wavSeconds(wav: PcmWav): number {
  return wav.data.length / (wav.sampleRate * wav.channels * 2);
}

function header(sampleRate: number, channels: number, dataBytes: number) {
  const out = Buffer.alloc(44);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(PCM_FORMAT, 20);
  out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * channels * 2, 28);
  out.writeUInt16LE(channels * 2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(dataBytes, 40);
  return out;
}

/**
 * Joins PCM16 WAV files end to end under one rewritten header. Every file must
 * share the first one's sample rate and channel count.
 */
export function joinWavs(files: Buffer[]): Buffer {
  if (!files.length) throw new Error('No WAV files to join');
  const parsed = files.map(readWav);
  const {sampleRate, channels} = parsed[0];
  for (const wav of parsed) {
    if (wav.sampleRate !== sampleRate) {
      throw new Error(
        `WAV sample rates differ: ${wav.sampleRate} and ${sampleRate}`,
      );
    }
    if (wav.channels !== channels) {
      throw new Error(`WAV channels differ: ${wav.channels} and ${channels}`);
    }
  }
  // Keep whole sample frames so the next file's audio stays aligned.
  const frame = channels * 2;
  const chunks = parsed.map(wav =>
    wav.data.subarray(0, wav.data.length - (wav.data.length % frame)),
  );
  const dataBytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  return Buffer.concat([header(sampleRate, channels, dataBytes), ...chunks]);
}
