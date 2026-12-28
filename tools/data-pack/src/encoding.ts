/** Single-byte Windows code pages, where every byte maps to one character and back, and UTF-8. */
export const ENCODINGS = ['ascii', 'utf-8', 'cp1250', 'cp1251', 'cp1252'] as const;
export type Encoding = (typeof ENCODINGS)[number];

const tables = new Map<Encoding, { chars: string; bytes: Map<string, number> }>();
function table(encoding: Encoding) {
  let found = tables.get(encoding);
  if (!found) {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const chars = new TextDecoder(`windows-${encoding.slice(2)}`).decode(all);
    found = { chars, bytes: new Map([...chars].map((c, i) => [c, i])) };
    tables.set(encoding, found);
  }
  return found;
}

export function decode(data: Uint8Array, encoding: Encoding): string {
  if (encoding === 'ascii' && data.some((byte) => byte > 127)) throw new Error('Not an ASCII text');
  if (encoding === 'ascii' || encoding === 'utf-8')
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  const { chars } = table(encoding);
  let out = '';
  for (const byte of data) out += chars[byte];
  return out;
}

export function encode(text: string, encoding: Encoding): Buffer {
  if (encoding === 'utf-8') return Buffer.from(text, 'utf8');
  const out = Buffer.allocUnsafe(text.length);
  const bytes = encoding === 'ascii' ? undefined : table(encoding).bytes;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    const byte = bytes ? bytes.get(char) : char.charCodeAt(0) < 128 ? char.charCodeAt(0) : undefined;
    if (byte === undefined) throw new Error(`${JSON.stringify(char)} has no place in ${encoding}`);
    out[i] = byte;
  }
  return out;
}
