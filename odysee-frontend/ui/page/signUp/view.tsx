import React from 'react';
import HyperbeamSignUp from 'component/hyperbeamSignUp';
import Page from 'component/page';
export default function SignUpPage() {
  return (
    <Page authPage noFooter>
      <HyperbeamSignUp />
    </Page>
  );
}
