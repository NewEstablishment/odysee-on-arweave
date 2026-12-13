import { hyperbeamStoreReadPath } from 'util/hyperbeam';
import { activeWalletSigner } from 'util/hyperbeamAccount';
import { hyperbeamNodeBase } from 'util/hyperbeamDevices';

export default async function uploadThumbnail(data: FormData): Promise<any> {
  const file = data.get('file-input');
  if (!(file instanceof Blob)) throw new Error('Thumbnail upload requires a file.');

  const base = hyperbeamNodeBase();
  if (!base) throw new Error('No HyperBEAM node configured for thumbnail upload.');

  const id = await activeWalletSigner().write(file.type ? file : file.slice(0, file.size, 'image/jpeg'), 'thumbnail');
  return { type: 'success', message: `${base}/${hyperbeamStoreReadPath(id)}` };
}
