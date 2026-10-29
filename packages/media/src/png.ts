const signature = [137, 80, 78, 71, 13, 10, 26, 10];
function crc(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}
function chunk(type: string, text: string): Uint8Array {
  const content = new TextEncoder().encode(type + text);
  const bytes = new Uint8Array(content.length + 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, content.length - 4);
  bytes.set(content, 4);
  view.setUint32(bytes.length - 4, crc(content));
  return bytes;
}

function annotatePng(
  bytes: Uint8Array,
  fiction: boolean,
  kind: 'share' | 'illustration',
  illustrated: boolean,
): Uint8Array {
  if (bytes.length > 20000000 || !signature.every((value, index) => bytes[index] === value))
    throw new Error('INVALID_SHARE_IMAGE');
  const parts: Uint8Array[] = [new Uint8Array(signature)];
  let ended = false;
  for (let offset = 8; offset + 12 <= bytes.length; ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.length - offset);
    const length = view.getUint32(0);
    if (length > bytes.length - offset - 12) throw new Error('INVALID_SHARE_IMAGE');
    const type = new TextDecoder().decode(bytes.slice(offset + 4, offset + 8));
    const encoded = bytes.subarray(offset + 4, offset + 8 + length);
    if (crc(encoded) !== view.getUint32(length + 8)) throw new Error('INVALID_SHARE_IMAGE');
    if (type === 'IEND') {
      parts.push(
        chunk('tEXt', 'Software\0Life Scribe'),
        chunk('tEXt', `AI-Assistance\0${kind === 'share' ? 'privacy-redaction-or-review' : 'text-to-image'}`),
        chunk('tEXt', `Fiction\0${fiction ? 'true' : 'false'}`),
        chunk('tEXt', `AI-Illustration\0${illustrated ? 'true' : 'false'}`),
      );
      parts.push(bytes.slice(offset, offset + length + 12));
      ended = true;
      break;
    }
    // Keep raster essentials and replace all pre-existing ancillary metadata with public labels.
    if (['IHDR', 'PLTE', 'IDAT', 'tRNS', 'sRGB', 'gAMA', 'cHRM'].includes(type))
      parts.push(bytes.slice(offset, offset + length + 12));
    offset += length + 12;
  }
  if (!ended || !parts.some((part) => new TextDecoder().decode(part.slice(4, 8)) === 'IHDR'))
    throw new Error('INVALID_SHARE_IMAGE');
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

export function annotateSharePng(bytes: Uint8Array, fiction: boolean, illustrated = false): Uint8Array {
  return annotatePng(bytes, fiction, 'share', illustrated);
}
export function annotateIllustrationPng(bytes: Uint8Array): Uint8Array {
  return annotatePng(bytes, true, 'illustration', true);
}
