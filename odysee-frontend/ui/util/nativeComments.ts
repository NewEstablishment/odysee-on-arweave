// A comment is a `reference@1.0` (see `nativeReferences.ts`) whose ID is the
// comment's identity: replies, reactions and controls name it. The reference
// points to the comment item: a signed item with the content it is on
// (`claim-id`), the comment it replies to (`parent-id`, absent at the top),
// the author's channel (`author`, a channel's reference ID, or a legacy
// channel's claim ID) and the text
// (`body`). An edit is a new item in the same place and a `set`; a delete is
// a `set` to a tombstone.

export const NATIVE_COMMENT_SCHEMA = 'odysee-comment@1.0';
export const NATIVE_COMMENT_TYPE = 'comment';
const idPattern = /^[A-Za-z0-9_-]{43}$/;
const channelPattern = /^(?:[A-Za-z0-9_-]{43}|[0-9a-f]{40})$/;

export type NativeComment = {
  target: string;
  parent_id?: string;
  author: string;
  body: string;
  support_amount?: string;
  support_tx_id?: string;
  sticker?: boolean;
  mentioned_channels?: Array<any>;
  is_protected?: boolean;
};

export function nativeCommentItem(comment: NativeComment): Record<string, any> {
  return Object.fromEntries(
    Object.entries({
      schema: NATIVE_COMMENT_SCHEMA,
      type: NATIVE_COMMENT_TYPE,
      'claim-id': comment.target,
      'parent-id': comment.parent_id,
      author: comment.author,
      body: comment.body,
      'support-amount': comment.support_amount,
      'support-tx-id': comment.support_tx_id,
      sticker: comment.sticker,
      'mentioned-channels': comment.mentioned_channels && JSON.stringify(comment.mentioned_channels),
      'is-protected': comment.is_protected,
    }).filter(([, value]) => value !== undefined && value !== null && value !== '')
  );
}

// Inputs must already have exact commitment verification.
export function normalizeNativeComment(payload: Record<string, any>): NativeComment | null {
  const target = payload?.['claim-id'];
  const parent = payload?.['parent-id'];
  const body = payload?.body ?? payload?.data;
  if (
    payload?.schema !== NATIVE_COMMENT_SCHEMA ||
    payload.type !== NATIVE_COMMENT_TYPE ||
    typeof target !== 'string' ||
    !target ||
    (parent !== undefined && !idPattern.test(parent)) ||
    !channelPattern.test(payload.author) ||
    typeof body !== 'string' ||
    !body.trim()
  )
    return null;
  const mentions = parseList(payload['mentioned-channels']);
  return {
    target,
    parent_id: parent,
    author: payload.author,
    body,
    support_amount: payload['support-amount'],
    support_tx_id: payload['support-tx-id'],
    sticker: flag(payload.sticker),
    mentioned_channels: mentions,
    is_protected: flag(payload['is-protected']),
  };
}

// An edit keeps the comment where it is and by whom.
export function sameNativeCommentPlace(left: NativeComment, right: NativeComment): boolean {
  return left.target === right.target && left.parent_id === right.parent_id && left.author === right.author;
}

function flag(value: any): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return value === true || value === 'true';
}

function parseList(value: any): Array<any> | undefined {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return undefined;
  try {
    const list = JSON.parse(value);
    return Array.isArray(list) ? list : undefined;
  } catch {
    return undefined;
  }
}
