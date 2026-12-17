import { activeWalletSigner, getHyperbeamAccount } from 'util/hyperbeamAccount';
import { hyperbeamNodeBase } from 'util/hyperbeamDevices';
import { hyperbeamReadUrl } from 'util/hyperbeamRead';
import { sha256 } from 'util/nativeHls';
import { storeVideoItems } from './hyperbeamUpload';

export default async function uploadThumbnail(data: FormData, forVideo = false): Promise<any> {
  const file = data.get('file-input');
  if (!(file instanceof Blob)) throw new Error('Thumbnail upload requires a file.');

  const base = hyperbeamNodeBase();
  if (!base) throw new Error('No HyperBEAM node configured for thumbnail upload.');

  // The picker can generate the same frame again after an interrupted upload.
  const signer = activeWalletSigner();
  const profile = forVideo && getHyperbeamAccount()?.id;
  const image = file.type ? file : file.slice(0, file.size, 'image/jpeg');
  const id = profile
    ? (await storeVideoItems([{ body: image, hash: await sha256(await image.arrayBuffer()) }], profile, signer))[0]
    : await signer.write((write) => write(image, 'thumbnail'));
  return { type: 'success', message: hyperbeamReadUrl(base, id) };
}
