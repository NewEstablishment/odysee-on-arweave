# Keep the Gateway Wallet in the browser

Superseded by [self-custody](self-custody.md): the page has no Gateway
Wallet. This records the beta's identity.

Signup requests `/~secret@1.0/generate?persist=client`. Stock HyperBEAM sends
the wallet and its access credential as Secure, HttpOnly cookies. The node
can sign a payload on the browser's behalf without keeping the key in an
operator store. A node restart preserves access while the cookies survive.

Sign-out hides the profile and leaves the wallet in place. The same browser
can recover its profile or create another profile owned by the same signer.
Clearing the cookies loses access. This decision does not migrate earlier
operator-held wallets. See [stock writes](stock-writes.md).
