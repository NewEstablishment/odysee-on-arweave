import * as React from 'react';
import Button from 'component/button';
import { buildURI } from 'util/lbryURI';
import I18nMessage from 'component/i18nMessage';

type Props = {
  uri: string | null | undefined;
  myClaimForUri: StreamClaim | null | undefined;
  myClaimForUriCaseInsensitive: StreamClaim | null | undefined;
  isStillEditing: boolean;
  onEditMyClaim: (arg0: any, arg1: string) => void;
};

function NameHelpText(props: Props) {
  const { uri, myClaimForUri, myClaimForUriCaseInsensitive, onEditMyClaim, isStillEditing } = props;
  let nameHelpText;

  if (isStillEditing) {
    nameHelpText = __('You are currently editing this claim.');
  } else if (uri && myClaimForUri) {
    const isPreviewClaim = myClaimForUri.claim_id?.startsWith('__preview_');
    if (isPreviewClaim) {
      nameHelpText = (
        <div className="error__text">
          {__('Another upload is already using this URL. Please choose a different one.')}
        </div>
      );
    } else {
      const editUri = buildURI({
        streamName: myClaimForUri.name,
        streamClaimId: myClaimForUri.claim_id,
      });
      nameHelpText = (
        <div className="error__text" style={{ marginLeft: 0 }}>
          <I18nMessage
            tokens={{
              existing_uri: (
                <u>
                  <em>{uri}</em>
                </u>
              ),
            }}
          >
            You already have a claim at %existing_uri%. Publishing will update (overwrite) your existing claim.
          </I18nMessage>{' '}
          <Button
            button="link"
            label={__('Edit existing claim instead')}
            onClick={() => onEditMyClaim(myClaimForUri, editUri)}
          />
        </div>
      );
    }
  } else if (uri && myClaimForUriCaseInsensitive) {
    nameHelpText = <div className="error__text">{__('You already have a claim with this name.')}</div>;
  }

  return <React.Fragment>{nameHelpText}</React.Fragment>;
}

export default NameHelpText;
