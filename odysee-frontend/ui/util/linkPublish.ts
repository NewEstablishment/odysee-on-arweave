import { Lbryio } from 'lbryinc';

type LinkPublishParams = {
  uri: string;
  claim_id: string;
  outpoint: string;
  channel_claim_id?: string;
};

// Registers a published claim with the legacy internal API, which links it to
// the signed-in account.
export function linkPublish(
  claimResult: ChannelClaim | StreamClaim,
  successCb?: (claimResult: ChannelClaim | StreamClaim) => void
) {
  const { permanent_url: uri, claim_id: claimId, txid, nout, signing_channel: signingChannel } = claimResult;
  let channelClaimId;

  if (signingChannel) {
    channelClaimId = signingChannel.claim_id;
  }

  const outpoint = `${txid}:${nout}`;
  const params: LinkPublishParams = {
    uri,
    claim_id: claimId,
    outpoint,
  };

  if (channelClaimId) {
    params['channel_claim_id'] = channelClaimId;
  }

  Lbryio.call('event', 'publish', params).then(() => {
    if (successCb) successCb(claimResult);
  });
}
