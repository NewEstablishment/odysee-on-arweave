import { expect, test as base } from '@playwright/test';
import { checkBundler } from '../../scripts/stock-bundler.mjs';

export { expect };
export const test = base.extend({
  context: async ({ context }, use) => {
    const manifest = process.env.HYPERBEAM_MANIFEST_URL;
    base.skip(!manifest, 'Set HYPERBEAM_MANIFEST_URL to an isolated node manifest.');
    const { origin, hostname } = new URL(manifest);
    expect(hostname).toMatch(/^(127\.0\.0\.1|localhost)$/);
    const bundler = await checkBundler(origin);
    await context.route('**/*', async (route) => {
      const request = route.request();
      if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return route.fallback();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/~relay@1.0/call') {
        expect(request.url()).toBe(bundler.url);
        await bundler.credit(request.postDataBuffer());
      }
      return route.fallback();
    });
    await use(context);
  },
});
