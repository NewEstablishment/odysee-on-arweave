// A reaction is a `reference@1.0` (see `nativeReferences.ts`), one per
// committer and target. Its value is a signed reaction item: the target (an
// upload's or a comment's ID, or a legacy claim ID), whether that is content
// or a comment, and the reaction (`like`, `dislike`, or `none` once cleared).
// A switch or a clear writes a new item and a `set`. The init carries the
// target and subject, so `~query@1.0` finds every reference on a target; the
// init's signer is the one who reacted.
import { validTarget } from './nativeMessageFields.ts';

export const NATIVE_REACTION_SCHEMA = 'odysee-reaction@1.0';
export const NATIVE_REACTION_TYPE = 'reaction';
export const NATIVE_REACTION_REFERENCE_TYPE = 'odysee-reaction';

export type NativeReactionKind = 'like' | 'dislike';
export type NativeReactionSubject = 'content' | 'comment';
export type NativeReactionState = NativeReactionKind | 'none';

export type NativeReaction = {
  target: string;
  subject: NativeReactionSubject;
  reaction: NativeReactionState;
  owner: string;
};

export type NativeReactionProjection = {
  my_reactions: Record<string, Record<NativeReactionKind, number>>;
  others_reactions: Record<string, Record<NativeReactionKind, number>>;
};

export function nativeReactionReferenceKeys(target: string, subject: NativeReactionSubject): Record<string, string> {
  return { 'reference-type': NATIVE_REACTION_REFERENCE_TYPE, target, subject };
}

export function nativeReactionItem(
  target: string,
  subject: NativeReactionSubject,
  reaction: NativeReactionState
): Record<string, any> {
  return { schema: NATIVE_REACTION_SCHEMA, type: NATIVE_REACTION_TYPE, target, subject, reaction };
}

// Inputs must already have exact commitment verification. The item must be
// on the target and subject its reference names.
export function normalizeNativeReaction(
  payload: Record<string, any>,
  owner: string,
  keys: Record<string, string>
): NativeReaction | null {
  if (
    payload?.schema !== NATIVE_REACTION_SCHEMA ||
    payload.type !== NATIVE_REACTION_TYPE ||
    payload.target !== keys.target ||
    payload.subject !== keys.subject ||
    !validNativeReactionTarget(payload.target) ||
    !['content', 'comment'].includes(payload.subject) ||
    !['like', 'dislike', 'none'].includes(payload.reaction) ||
    !owner
  )
    return null;
  return { target: payload.target, subject: payload.subject, reaction: payload.reaction, owner };
}

// Counts take the current reaction of each committer.
export function projectNativeReactions(
  reactions: Array<NativeReaction>,
  viewerOwner?: string | null
): NativeReactionProjection {
  const myReactions: NativeReactionProjection['my_reactions'] = {};
  const othersReactions: NativeReactionProjection['others_reactions'] = {};

  reactions.forEach((reaction) => {
    if (reaction.reaction === 'none') return;
    const destination = viewerOwner && reaction.owner === viewerOwner ? myReactions : othersReactions;
    const counts = destination[reaction.target] || { like: 0, dislike: 0 };
    counts[reaction.reaction] += 1;
    destination[reaction.target] = counts;
  });

  return { my_reactions: myReactions, others_reactions: othersReactions };
}

export function validNativeReactionTarget(target: any): target is string {
  return validTarget(String(target || ''));
}

// The state a reaction moves to: a toggle of the current reaction and a
// removal of it clear it; removing another reaction changes nothing.
export function nextNativeReaction(
  current: NativeReactionState,
  reaction: NativeReactionKind,
  change: { remove?: boolean; toggle?: boolean }
): NativeReactionState {
  if (change.remove) return current === reaction ? 'none' : current;
  return change.toggle && current === reaction ? 'none' : reaction;
}
