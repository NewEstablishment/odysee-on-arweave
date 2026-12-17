import { describe, expect, it } from '@voidzero-dev/vite-plus-test';
import { shouldGenerateVttSprite } from './use-vtt-sprite';

describe('shouldGenerateVttSprite', () => {
  it('does not create a competing hidden player for HyperBEAM media', () => {
    expect(shouldGenerateVttSprite(`https://example.test/lbry/${'a'.repeat(43)}/outputs/0`, 730, false)).toBe(false);
  });

  it('retains generated scrub previews for ordinary media sources', () => {
    expect(shouldGenerateVttSprite('https://cdn.example/video.mp4', 730, false)).toBe(true);
  });

  it('does not replace an existing native storyboard', () => {
    expect(shouldGenerateVttSprite('https://cdn.example/video.mp4', 730, true)).toBe(false);
  });
});
