import {describe, expect, it} from 'vitest';
import {joinWavs, readWav} from '../../src/module/api/ai/voice/wav-join';

function wav(samples: number[], sampleRate = 24_000, channels = 2): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => data.writeInt16LE(s, i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

describe('joinWavs', () => {
  it('joins two recordings into one', () => {
    const joined = joinWavs([wav([1, 2, 3, 4]), wav([5, 6])]);

    expect(joined.toString('ascii', 0, 4)).toBe('RIFF');
    expect(joined.readUInt32LE(4)).toBe(joined.length - 8);
    const parsed = readWav(joined);
    expect(parsed.sampleRate).toBe(24_000);
    expect(parsed.channels).toBe(2);
    const samples = [];
    for (let i = 0; i < parsed.data.length; i += 2) {
      samples.push(parsed.data.readInt16LE(i));
    }
    expect(samples).toEqual([1, 2, 3, 4, 5, 6]);
    // One header only: the second file's header is not in the data.
    expect(joined.length).toBe(44 + 12);
  });

  it('joinWavs throws on mismatched sample rates', () => {
    expect(() => joinWavs([wav([1, 2], 24_000), wav([3, 4], 16_000)])).toThrow(
      /sample rate/i,
    );
  });

  it('throws on mismatched channels', () => {
    expect(() =>
      joinWavs([wav([1, 2], 24_000, 2), wav([3, 4], 24_000, 1)]),
    ).toThrow(/channels/i);
  });

  it('rejects audio that is not 16-bit PCM', () => {
    const file = wav([1, 2]);
    file.writeUInt16LE(3, 20); // IEEE float
    expect(() => joinWavs([file])).toThrow(/PCM16/);
  });
});
