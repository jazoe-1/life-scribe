// Audio-only WebM/Opus streams may omit the Segment Duration element (e.g. MediaRecorder timeslices).
// Derive duration from encoded packet timestamps and RFC 6716 frame durations, never client wall time.
type Vint = { value: number; length: number; unknown: boolean };
function vint(bytes: Uint8Array, offset: number, id = false): Vint | undefined {
  const first = bytes[offset];
  if (!first) return;
  let length = 1;
  let marker = 128;
  while (!(first & marker) && length < 8) {
    length++;
    marker >>= 1;
  }
  if ((id && length > 4) || offset + length > bytes.length) return;
  let value = id ? first : first & (marker - 1);
  let unknown = !id && value === marker - 1;
  for (let index = 1; index < length; index++) {
    const byte = bytes[offset + index]!;
    value = value * 256 + byte;
    unknown = unknown && byte === 255;
  }
  if (!unknown && !Number.isSafeInteger(value)) return;
  return { value, length, unknown };
}
export function opusPacketDurationMs(packet: Uint8Array): number | undefined {
  if (!packet.length) return;
  const toc = packet[0]!;
  const config = toc >> 3;
  const frame =
    config < 12
      ? [10, 20, 40, 60][config % 4]!
      : config < 16
        ? [10, 20][config % 2]!
        : [2.5, 5, 10, 20][config % 4]!;
  const code = toc & 3;
  const count = code === 0 ? 1 : code === 3 ? (packet.length > 1 ? packet[1]! & 63 : 0) : 2;
  const duration = count * frame;
  return duration > 0 && duration <= 120 ? duration : undefined;
}
const masters = new Set([0x1a45dfa3, 0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0x1f43b675, 0xa0]);
const segmentChildren = new Set([
  0x1f43b675, 0x1549a966, 0x1654ae6b, 0x1c53bb6b, 0x1254c367, 0x114d9b74, 0x1043a770, 0x1941a469,
]);
export function webmOpusDurationMs(bytes: Uint8Array): number | undefined {
  if (
    bytes.length > 10000000 ||
    bytes[0] !== 0x1a ||
    bytes[1] !== 0x45 ||
    bytes[2] !== 0xdf ||
    bytes[3] !== 0xa3
  )
    return;
  let scale = 1000000;
  let docType = '';
  let count = 0;
  type Track = { number?: number; type?: number; codec?: string; opusHead?: boolean };
  const tracks: Track[] = [];
  const packets: { track: number; ticks: number; duration: number }[] = [];
  const text = (start: number, end: number) => new TextDecoder().decode(bytes.subarray(start, end));
  const uint = (start: number, end: number) => {
    if (end - start > 8 || end === start) throw new Error('INTEGER');
    let value = 0;
    for (let i = start; i < end; i++) value = value * 256 + bytes[i]!;
    if (!Number.isSafeInteger(value)) throw new Error('INTEGER');
    return value;
  };
  function walk(start: number, end: number, master = 0, clusterTicks = 0, track?: Track, depth = 0): number {
    if (depth > 8) throw new Error('DEPTH');
    let offset = start;
    while (offset < end) {
      if (++count > 100000) throw new Error('ELEMENT_LIMIT');
      const identifier = vint(bytes, offset, true);
      if (!identifier) throw new Error('ID');
      if (master === 0x1f43b675 && segmentChildren.has(identifier.value)) return offset;
      const size = vint(bytes, offset + identifier.length);
      if (!size) throw new Error('SIZE');
      const content = offset + identifier.length + size.length;
      const finish = size.unknown ? end : content + size.value;
      if (finish > end || finish <= offset) throw new Error('TRUNCATED');
      const id = identifier.value;
      if (size.unknown && id !== 0x18538067 && id !== 0x1f43b675) throw new Error('UNKNOWN_SIZE');
      if (masters.has(id)) {
        const entry: Track | undefined = id === 0xae ? {} : track;
        const next = walk(content, finish, id, id === 0x1f43b675 ? 0 : clusterTicks, entry, depth + 1);
        if (id === 0xae && entry) tracks.push(entry);
        offset = size.unknown ? next : finish;
      } else {
        if (id === 0x4282) docType = text(content, finish);
        else if (id === 0x2ad7b1) scale = uint(content, finish);
        else if (id === 0xe7) clusterTicks = uint(content, finish);
        else if (track && id === 0xd7) track.number = uint(content, finish);
        else if (track && id === 0x83) track.type = uint(content, finish);
        else if (track && id === 0x86) track.codec = text(content, finish);
        else if (track && id === 0x63a2)
          track.opusHead = finish - content >= 19 && text(content, content + 8) === 'OpusHead';
        else if (id === 0xa3 || id === 0xa1) {
          const number = vint(bytes, content);
          if (!number || number.unknown || content + number.length + 3 >= finish) throw new Error('BLOCK');
          const at = content + number.length;
          if (bytes[at + 2]! & 6) throw new Error('LACING');
          const relative = new DataView(bytes.buffer, bytes.byteOffset + at, 2).getInt16(0);
          const duration = opusPacketDurationMs(bytes.subarray(at + 3, finish));
          if (duration === undefined) throw new Error('OPUS');
          packets.push({ track: number.value, ticks: clusterTicks + relative, duration });
        }
        offset = finish;
      }
    }
    return offset;
  }
  try {
    walk(0, bytes.length);
    if (
      docType !== 'webm' ||
      tracks.length !== 1 ||
      tracks[0]?.type !== 2 ||
      tracks[0].codec !== 'A_OPUS' ||
      !tracks[0].opusHead ||
      scale <= 0 ||
      scale > 1000000000 ||
      !packets.length
    )
      return;
    let first = Number.POSITIVE_INFINITY;
    let last = 0;
    let previous = Number.NEGATIVE_INFINITY;
    for (const packet of packets) {
      if (packet.track !== tracks[0].number || packet.ticks < previous) return;
      previous = packet.ticks;
      const start = (packet.ticks * scale) / 1000000;
      first = Math.min(first, start);
      last = Math.max(last, start + packet.duration);
    }
    const duration = Math.ceil(last - first);
    return duration > 0 && duration <= 1800000 ? duration : undefined;
  } catch {
    return;
  }
}
