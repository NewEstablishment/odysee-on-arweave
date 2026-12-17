// A content owner's comment controls are `reference@1.0`s (see
// `nativeReferences.ts`), each found by its init's keys with `~query@1.0`:
// - one per content: the comments the owner hides, pins and hearts there;
// - one per owner: the channels the owner blocks from all of their content,
//   each until an optional time.
// Each value is a signed item whose body is the current list. A change writes
// a new item and a `set`. The init's signer must be the content's owner.

export const NATIVE_COMMENT_CONTROL_SCHEMA = 'odysee-comment-control@1.0';
export const NATIVE_COMMENT_CONTROLS_TYPE = 'comment-controls';
export const NATIVE_COMMENT_BLOCKS_TYPE = 'comment-blocks';
export const NATIVE_COMMENT_CONTROLS_REFERENCE_TYPE = 'odysee-comment-controls';
export const NATIVE_COMMENT_BLOCKS_REFERENCE_TYPE = 'odysee-comment-blocks';
// JSON as text, as for follow lists (see `nativeSubscriptions.ts`).
const CONTENT_TYPE = 'text/plain; charset=utf-8';
const idPattern = /^[A-Za-z0-9_-]{43}$/;

export type NativeCommentControlKind = 'hidden' | 'pinned' | 'hearted';
export type NativeCommentControls = Record<NativeCommentControlKind, Array<string>>;
export type NativeCommentBlock = { channel: string; name: string; expires_at?: number };

export type NativeCommentControlProjection = {
  hidden: boolean;
  blocked: boolean;
  is_pinned: boolean;
  creator_liked: boolean;
};

const KINDS: Array<NativeCommentControlKind> = ['hidden', 'pinned', 'hearted'];

export function emptyNativeCommentControls(): NativeCommentControls {
  return { hidden: [], pinned: [], hearted: [] };
}

export function nativeCommentControlsReferenceKeys(target: string): Record<string, string> {
  return { 'reference-type': NATIVE_COMMENT_CONTROLS_REFERENCE_TYPE, target };
}

export function nativeCommentBlocksReferenceKeys(owner: string): Record<string, string> {
  return { 'reference-type': NATIVE_COMMENT_BLOCKS_REFERENCE_TYPE, 'content-owner': owner };
}

export function nativeCommentControlsItem(target: string, controls: NativeCommentControls): Record<string, any> {
  return {
    schema: NATIVE_COMMENT_CONTROL_SCHEMA,
    type: NATIVE_COMMENT_CONTROLS_TYPE,
    target,
    'content-type': CONTENT_TYPE,
    body: JSON.stringify(controls),
  };
}

export function nativeCommentBlocksItem(owner: string, blocks: Array<NativeCommentBlock>): Record<string, any> {
  return {
    schema: NATIVE_COMMENT_CONTROL_SCHEMA,
    type: NATIVE_COMMENT_BLOCKS_TYPE,
    'content-owner': owner,
    'content-type': CONTENT_TYPE,
    body: JSON.stringify(
      blocks.map((block) => ({
        channel: block.channel,
        name: block.name,
        ...(block.expires_at !== undefined && { 'expires-at': block.expires_at }),
      }))
    ),
  };
}

// Inputs must already have exact commitment verification. Null when the item
// is not the controls of that content.
export function normalizeNativeCommentControls(
  payload: Record<string, any>,
  target: string
): NativeCommentControls | null {
  if (
    payload?.schema !== NATIVE_COMMENT_CONTROL_SCHEMA ||
    payload.type !== NATIVE_COMMENT_CONTROLS_TYPE ||
    payload.target !== target
  )
    return null;
  const value = parseBody(payload);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const controls = emptyNativeCommentControls();
  for (const kind of KINDS) {
    const ids = value[kind] ?? [];
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && idPattern.test(id))) return null;
    controls[kind] = Array.from(new Set<string>(ids));
  }
  return controls;
}

// Null when the item is not that owner's block list.
export function normalizeNativeCommentBlocks(
  payload: Record<string, any>,
  owner: string
): Array<NativeCommentBlock> | null {
  if (
    payload?.schema !== NATIVE_COMMENT_CONTROL_SCHEMA ||
    payload.type !== NATIVE_COMMENT_BLOCKS_TYPE ||
    payload['content-owner'] !== owner
  )
    return null;
  const value = parseBody(payload);
  if (!Array.isArray(value)) return null;
  const blocks: Array<NativeCommentBlock> = [];
  for (const entry of value) {
    const expiresAt = entry?.['expires-at'];
    if (
      typeof entry?.channel !== 'string' ||
      !idPattern.test(entry.channel) ||
      typeof entry.name !== 'string' ||
      (expiresAt !== undefined && !(Number.isSafeInteger(expiresAt) && expiresAt > 0))
    )
      return null;
    if (blocks.some((block) => block.channel === entry.channel)) continue;
    blocks.push({
      channel: entry.channel,
      name: entry.name,
      ...(expiresAt !== undefined && { expires_at: expiresAt }),
    });
  }
  return blocks;
}

export function withNativeCommentControl(
  controls: NativeCommentControls,
  kind: NativeCommentControlKind,
  commentId: string,
  enabled: boolean
): NativeCommentControls {
  const others = controls[kind].filter((id) => id !== commentId);
  return { ...controls, [kind]: enabled ? [...others, commentId] : others };
}

export function withNativeCommentBlock(
  blocks: Array<NativeCommentBlock>,
  channel: string,
  block: NativeCommentBlock | null
): Array<NativeCommentBlock> {
  const others = blocks.filter((entry) => entry.channel !== channel);
  return block ? [...others, block] : others;
}

export function sameNativeCommentBlocks(left: Array<NativeCommentBlock>, right: Array<NativeCommentBlock>): boolean {
  return blocksKey(left) === blocksKey(right);
}

// A block ends at its time, in seconds.
export function isNativeCommentBlockActive(block: NativeCommentBlock | undefined, now = Date.now()): boolean {
  return Boolean(block && (!block.expires_at || block.expires_at * 1000 > now));
}

// Pins apply to top-level comments only, and not while a comment is hidden or
// its author blocked.
export function projectNativeCommentControlState(
  comment: Record<string, any>,
  controls: NativeCommentControls,
  blocks: Array<NativeCommentBlock>,
  now = Date.now()
): NativeCommentControlProjection {
  const commentId = String(comment?.comment_id || '');
  const author = String(comment?.channel_id || '');
  const hidden = controls.hidden.includes(commentId);
  const blocked = Boolean(
    author &&
    isNativeCommentBlockActive(
      blocks.find((block) => block.channel === author),
      now
    )
  );
  return {
    hidden,
    blocked,
    is_pinned: !hidden && !blocked && !comment?.parent_id && controls.pinned.includes(commentId),
    creator_liked: controls.hearted.includes(commentId),
  };
}

function blocksKey(blocks: Array<NativeCommentBlock>): string {
  return JSON.stringify([...blocks].sort((left, right) => left.channel.localeCompare(right.channel)));
}

function parseBody(payload: Record<string, any>): any {
  const body = payload.data ?? payload.body;
  if (typeof body !== 'string') return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
