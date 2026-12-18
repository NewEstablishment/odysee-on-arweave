# Wallet inventory

First surveyed at 9fe4b3d; the signing table is updated for
[self-custody](../decisions/self-custody.md). Paths below are relative to
`odysee-frontend/`. Component and page directories refer to their `view.tsx`
files unless stated otherwise.

## What signs today

| File | Authority and effect |
| --- | --- |
| `ui/util/walletSigner.ts` | The only native write path. Connects the account's wallet (PermawebOS extension, Wander or web wallet), asks it to sign ANS-104 items, checks each against the page's copy and the account, stores each once and has the wallet dispatch each action's bundle. Wraps private content keys to `getActivePublicKey` and opens them with `decrypt`. |
| `ui/util/webWallet.ts`, `ui/component/webWalletHost` | Embeds the PermawebOS web wallet (`@permawebos/web-wallet`) at its URL or `?web-wallet=`. |
| `ui/util/hyperbeamAccount.ts` | Signup and recovery with a wallet choice. Stores name, ID and the wallet; forgets an account without one. Follows wallet switches. |
| `ui/component/hyperbeamSignUp`, `ui/component/userSignIn` | Name form with the wallet picker, and login. |
| `ui/redux/actions/user.ts` | Restores an exact profile at boot and builds a native Redux user. |
| `ui/util/hyperbeam.ts` | Verifies exact commitment IDs and committers. Writes comments, controls, profile revisions, reactions, subscriptions, upload revisions, playlists, preferences and notification receipts through the account's signer. |
| `ui/util/nativeMessageVerification.ts` | Checks exact ID; `ownerAddress` gives an item's address for RSA and secp256k1 owners. No signing. |
| `ui/services/hyperbeamUpload.ts` | Has the signer write the bytes or the pieces, then the upload record. |
| `ui/services/thumbnailUpload.ts` | Signed write of thumbnail and profile image bytes. |
| `ui/util/weavemail.ts` | PermawebOS-Browser-derived envelope encryption, sealed to a public key. No wallet connector. |
| `build/arweave-manifest.mjs`, `build/static-manifest.mjs` | Node-only deployment tools. Sign ANS-104 items with a key file, outside the application. |

## Payment code

| File under ui/ | Capability |
| --- | --- |
| `component/app`, `component/wander` | Lazy mounts Wander Connect on authentication. Initializes embedded UI, listens for wallet loading, auth and balance events, invokes the payment connection. |
| `redux/actions/arwallet.ts` | Connects/disconnects the injected wallet, listens for switches, reads address and balances. Signs/verifies an unlock message. Signs AR transactions via arweave-js, or AO USDC transfers via aoconnect for tips. |
| `redux/actions/payments.ts` | Reads active public key and signs a registration message for payment address linking. |
| `redux/actions/memberships.ts` | Uses the AR transfer helper or aoconnect's data-item signer for an AO membership payment. |
| `effects/use-ar-status.ts` | Detects injected ArConnect or embedded auth and initiates reconnection. |
| `redux/reducers/arwallet.ts`, `redux/selectors/arwallet.ts`, `constants/action_types.ts` | Payment session, balance and status actions, state and selectors. |
| `component/walletConnect`, `component/walletStatus` | Reads the active address or prompts a connection. |
| `modal/modalArweaveConnect`, `modal/modalCryptoDisclaimers` | Onboarding, registration, default-wallet choice, disconnect and opening the embedded wallet. |
| `page/arAccount/overview`, `page/paymentAccount/overview` | Reads active address for account display. |
| `page/arAccount`, `page/paymentAccount`, their two `arWallets` views | Manage linked payment accounts and show the active one. |
| `page/arAccount/buyAr` | Purchase-provider UI. |
| `component/header`, `component/wanderButton`, `component/walletBalance`, `component/walletSpendableBalanceHelp` | Entry point, backup and balance displays, connection help. |
| `component/joinMembershipCard/internal/confirmationPage`, `component/walletSendTip`, `component/publish/shared/publishPrice` | Connect, tip and payment eligibility controls. |
| `component/walletSwap` | Incidental mention in a comment. |
| `types/window.d.ts`, `constants/icons.ts`, `component/common/icon-custom.tsx`, `component/{wander,wanderButton}/style.scss` | Window declaration, icon and styling only. |

`package.json` already brings in Wander Connect, arconnect declarations,
aoconnect and arweave-js. Both `createDataItemSigner` calls feed payment
transfers. None of the native paths consumes a payment signer. There is no
arweave.app client or PermawebOS injected-provider integration at base.

## Primary sources and second survey

- [Wander](https://github.com/wanderwallet/wander-docs/blob/main/api/sign-dataitem.md)
  returns signed ANS-104 bytes. The page requests `ACCESS_ADDRESS`,
  `ACCESS_PUBLIC_KEY`, `SIGN_TRANSACTION`, `DISPATCH` and `DECRYPT` through
  [connect](https://github.com/wanderwallet/wander-docs/blob/main/api/connect.md).
  No arbitrary-message signature is needed.
- The Permaweb organization's [Bazar wallet adapter](https://github.com/permaweb/bazar/blob/main/src/api/wallet.ts)
  and [wallet chooser](https://github.com/permaweb/bazar/blob/main/src/providers/WalletProvider.tsx)
  identify PermawebOS as `window.permawebConnect`. The two globals can refer to
  one object. Their source establishes selection and connection. It does not
  guarantee `signDataItem` on every version. Require that method at runtime.
- arweave.app's connector verifies text and rejects byte arrays, so it
  cannot sign video; it is not offered
  ([wallet signers](../decisions/wallet-signers.md)).
- The second pass changed the plan from reusing the payment connection to
  isolating native signing. The payment connection asks for dispatch,
  encryption and token access and assumes an embedded instance. It can
  compete for the same injected global. Neither wallet's message-signing
  shortcut establishes a raw RFC 9421 RSA-PSS/SHA-512 contract.
