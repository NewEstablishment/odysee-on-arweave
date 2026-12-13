export const GATEWAY_WALLET_PATH = '/~secret@1.0/generate?persist=client';
export const NATIVE_WRITE_PATH =
  '/~message@1.0/commit&message-subject=payload&commitment-device=secret@1.0&cache-control=no-cache,store';

// The node may also sign the response hashpath. Only the wallet signs
// the subject. Its single commitment key is the signed message ID.
export function nativeWriteId(message: NativeMessagePayload): string {
  const ids = Object.keys(message?.commitments || {}).filter((id) => {
    const { committer, committed } = message.commitments[id];
    return committer && Array.isArray(committed) && committed.some((key) => key !== 'hashpath');
  });
  if (ids.length !== 1 || !/^[\w-]{43}$/.test(ids[0])) throw new Error('Expected one signed message commitment');
  return ids[0];
}

export type NativeMessagePayload = Record<string, any>;

export type VerifiedNativeMessage<T extends NativeMessagePayload = NativeMessagePayload> = {
  messageId: string;
  payload: T;
  owner: string;
  committers: Array<string>;
};

export type NativeMessageVerificationDependencies<T extends NativeMessagePayload = NativeMessagePayload> = {
  loadPayload: (messageId: string) => Promise<T | null>;
  verifyCommitment: (messageId: string) => Promise<boolean>;
  loadCommitter: (messageId: string) => Promise<string | null>;
};

export async function verifyNativeMessage<T extends NativeMessagePayload = NativeMessagePayload>(
  messageId: string,
  dependencies: NativeMessageVerificationDependencies<T>,
  knownPayload?: T | null
): Promise<VerifiedNativeMessage<T> | null> {
  const normalizedId = String(messageId || '').replace(/^\/+/, '');
  if (!isNativeMessageId(normalizedId)) return null;

  try {
    const [payload, verified, rawCommitter] = await Promise.all([
      knownPayload || dependencies.loadPayload(normalizedId),
      dependencies.verifyCommitment(normalizedId),
      dependencies.loadCommitter(normalizedId),
    ]);
    const owner = normalizeCommitter(rawCommitter);
    if (!payload || verified !== true || !owner) return null;

    return {
      messageId: normalizedId,
      payload,
      owner,
      committers: [owner],
    };
  } catch (_error) {
    return null;
  }
}

export function isNativeMessageId(messageId: any): boolean {
  return /^[0-9A-Za-z_-]{41,128}$/.test(String(messageId || ''));
}

export function verifiedNativeOwnerMatches(recordOwner: unknown, activeOwner: unknown): boolean {
  return Boolean(activeOwner && recordOwner === activeOwner);
}

export function nativeMessageVersionRef(): string {
  const cryptoObject = typeof crypto !== 'undefined' ? crypto : undefined;
  if (cryptoObject?.randomUUID) return cryptoObject.randomUUID();
  if (cryptoObject?.getRandomValues) {
    const bytes = cryptoObject.getRandomValues(new Uint8Array(24));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('Secure randomness is unavailable for the native message reference.');
}

// HyperBEAM names an Arweave committer by its DID label, `uri-did-ar-<L><B>`:
// the address in lowercase, then 9 base36 characters whose 43 high bits mark
// each capital (or a `_` written as `-`). Any other form is returned as is.
export function committerAddress(committer: string): string {
  const match = /^uri-did-ar-([0-9a-z-]{43})([0-9a-z]{9})$/.exec(committer);
  if (!match) return committer;
  const flags = Math.floor(parseInt(match[2], 36) / 8);
  return Array.from(match[1], (char, index) => {
    if (Math.floor(flags / 2 ** (42 - index)) % 2 === 0) return char;
    return char === '-' ? '_' : char.toUpperCase();
  }).join('');
}

function normalizeCommitter(committer: any): string {
  const normalized = committerAddress(
    String(committer || '')
      .replace(/^"|"$/g, '')
      .trim()
  );
  return normalized && normalized.length <= 1024 ? normalized : '';
}
