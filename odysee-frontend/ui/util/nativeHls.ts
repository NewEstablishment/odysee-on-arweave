export const HLS_TYPE = 'application/vnd.apple.mpegurl';

export async function sha256(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

// The verified upload record pins the playlist bytes. The fragment stays
// in the player even on nodes that strip application headers on reads.
export function nativeHlsDigest(url?: string | null): string | undefined {
  return url?.match(/\/[\w-]{43}#sha256=([\w-]{43})$/)?.[1];
}
