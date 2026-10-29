import { expect, it } from 'vitest';
import { opusPacketDurationMs, webmOpusDurationMs } from './webm';

function element(id: number[], content: number[] | Uint8Array): Uint8Array {
  if (content.length >= 127) throw new Error('Fixture uses one-byte element sizes');
  return new Uint8Array([...id, 128 | content.length, ...content]);
}
function stream(options: { video?: boolean; codec?: string; lacing?: boolean; truncated?: boolean } = {}) {
  const header = element([0x1a, 0x45, 0xdf, 0xa3], element([0x42, 0x82], new TextEncoder().encode('webm')));
  const track = element(
    [0xae],
    new Uint8Array([
      ...element([0xd7], [1]),
      ...element([0x83], [options.video ? 1 : 2]),
      ...element([0x86], new TextEncoder().encode(options.codec ?? 'A_OPUS')),
      ...element(
        [0x63, 0xa2],
        [...new TextEncoder().encode('OpusHead'), 1, 1, 0, 0, 128, 187, 0, 0, 0, 0, 0],
      ),
    ]),
  );
  // Two packets 20 ms apart; config 19 encodes a single 20 ms CELT frame.
  const first = element([0xa3], [0x81, 0, 0, options.lacing ? 2 : 0, 19 << 3, 0]);
  const second = element([0xa3], [0x81, 0, 20, 0, 19 << 3, 0]);
  const cluster = new Uint8Array([
    0x1f,
    0x43,
    0xb6,
    0x75,
    0xff,
    ...element([0xe7], [0]),
    ...first,
    ...second,
  ]);
  const bytes = new Uint8Array([
    ...header,
    0x18,
    0x53,
    0x80,
    0x67,
    0xff,
    ...element([0x16, 0x54, 0xae, 0x6b], track),
    ...cluster,
  ]);
  return options.truncated ? bytes.slice(0, -1) : bytes;
}
it('derives duration without a Segment Duration field and handles consecutive unknown-size clusters', () => {
  expect(webmOpusDurationMs(stream())).toBe(40);
  const more = element([0xa3], [0x81, 0, 0, 0, 19 << 3, 0]);
  const bytes = new Uint8Array([
    ...stream(),
    0x1f,
    0x43,
    0xb6,
    0x75,
    0xff,
    ...element([0xe7], [40]),
    ...more,
  ]);
  expect(webmOpusDurationMs(bytes)).toBe(60);
});
it('does not invent duration for other codecs, video, unsupported lacing or truncated packets', () => {
  for (const options of [{ video: true }, { codec: 'A_VORBIS' }, { lacing: true }, { truncated: true }])
    expect(webmOpusDurationMs(stream(options))).toBeUndefined();
  expect(webmOpusDurationMs(new Uint8Array(20))).toBeUndefined();
});
it('reads Opus frame configuration and packet counts with a hard 120 ms packet limit', () => {
  expect(opusPacketDurationMs(new Uint8Array([0]))).toBe(10);
  expect(opusPacketDurationMs(new Uint8Array([3 << 3]))).toBe(60);
  expect(opusPacketDurationMs(new Uint8Array([16 << 3]))).toBe(2.5);
  expect(opusPacketDurationMs(new Uint8Array([(19 << 3) | 3, 6]))).toBe(120);
  expect(opusPacketDurationMs(new Uint8Array([(19 << 3) | 3, 7]))).toBeUndefined();
});
