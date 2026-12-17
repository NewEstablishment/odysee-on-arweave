// Shared field helpers for native committed messages. Every native feature
// reads the same wire shapes (kebab and snake key aliases, bounded text), so
// these live once. See docs/native-messages.md for the envelope contract
// these helpers implement.
import { isNativeMessageId } from './nativeMessageVerification.ts';

export { isNativeMessageId };

export function field(source: any, ...keys: Array<string>): any {
  for (const key of keys) {
    if (source?.[key] !== undefined && source?.[key] !== null) return source[key];
  }
}

export function optionalString(source: any): string | undefined {
  return typeof source === 'string' && source ? source : undefined;
}

export function integer(source: any, fallback: number): number {
  const parsed = Math.floor(Number(source));
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function normalizeMessageId(source: any): string {
  return String(source || '').replace(/^\/+/, '');
}

export function hasControlCharacters(source: string): boolean {
  return Array.from(source).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

export function hasUnsafeControlCharacters(source: string): boolean {
  return Array.from(source).some((character) => {
    const code = character.charCodeAt(0);
    return (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127;
  });
}

export function boundedText(value: string, maxLength: number): boolean {
  return value.trim().length > 0 && value.length <= maxLength && !hasControlCharacters(value);
}

export function validTarget(target: string): boolean {
  return target.length > 0 && target.length <= 1024 && !hasControlCharacters(target);
}
