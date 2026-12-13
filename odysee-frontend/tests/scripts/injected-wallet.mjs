import { readFile } from 'node:fs/promises';
import { generateWallet, walletAddress } from '../../build/arweave-manifest.mjs';

export async function injectWallet(page, provider) {
  const key = generateWallet();
  const address = walletAddress(key);
  const module = await readFile('node_modules/warp-arbundles/build/web/esm/bundle.js', 'utf8');
  await page.addInitScript(
    ({ key, address, provider, module }) => {
      if (window.top !== window) return;
      const url = URL.createObjectURL(new Blob([module], { type: 'text/javascript' }));
      const api = {
        walletName: provider === 'wander' ? 'ArConnect' : 'PermawebOS',
        async connect(permissions) {
          if (permissions.join(',') !== 'ACCESS_ADDRESS,SIGN_TRANSACTION') throw new Error('Unexpected permissions');
        },
        getActiveAddress: async () => address,
        async signDataItem({ data, tags }) {
          const { ArweaveSigner, createData } = await import(url);
          const signer = new ArweaveSigner(key);
          const item = createData(data, signer, { tags });
          await item.sign(signer);
          return new Uint8Array(item.getRaw()).buffer;
        },
      };
      window.arweaveWallet = api;
      if (provider === 'permaweb') window.permawebConnect = api;
    },
    { key, address, provider, module }
  );
  return address;
}
