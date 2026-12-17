# Wallet inventory at 9fe4b3d

Surveyed the active imports, sign calls, write endpoints and their callers.
Paths below are relative to `odysee-frontend/`. Component and page directories
refer to their `view.tsx` files unless stated otherwise.

## What signs today

| File | Authority and effect |
| --- | --- |
| `ui/util/hyperbeamAccount.ts` | Signup clears visible secret cookies and posts channel headers. Expects a reply ID. Stores name and ID. Login delegates verification and discovery. |
| `ui/component/hyperbeamSignUp`, `ui/component/userSignIn` | Name form and browser-session login. The latter initially shows legacy login. Neither selects a signer. |
| `ui/redux/actions/user.ts` | Restores an exact profile at boot and builds a native Redux user. |
| `ui/util/hyperbeam.ts` | Exports the cookie wallet in memory to encrypt and open private playlists, preferences and notification receipts. Verifies exact commitment IDs and committers. Posts comments, controls, profile revisions, reactions, subscriptions, upload revisions, playlists and notification receipts through `writeNativeMessage`. Uses a separate cookie write for preference records. |
| `ui/util/nativeMessageVerification.ts` | Checks exact ID and translates HyperBEAM DID labels to addresses. No signing. |
| `ui/services/hyperbeamUpload.ts` | Posts bytes, then the upload descriptor, with the cookie and resolves the signed record. |
| `ui/services/thumbnailUpload.ts` | Cookie write of thumbnail and profile image bytes. |
| `ui/util/weavemail.ts` | PermawebOS-Browser-derived envelope encryption. Its callers export the hosted recipient in memory. No wallet connector. |
| `build/arweave-manifest.mjs` | Node-only deployment tool. Signs ANS-104 items using warp-arbundles, outside the application. |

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
  returns signed ANS-104 bytes. Request `ACCESS_ADDRESS` and `SIGN_TRANSACTION`
  through [connect](https://github.com/wanderwallet/wander-docs/blob/main/api/connect.md).
  Neither dispatch permission nor an arbitrary-message signature is needed.
- The Permaweb organization's [Bazar wallet adapter](https://github.com/permaweb/bazar/blob/main/src/api/wallet.ts)
  and [wallet chooser](https://github.com/permaweb/bazar/blob/main/src/providers/WalletProvider.tsx)
  identify PermawebOS as `window.permawebConnect`. The two globals can refer to
  one object. Their source establishes selection and connection. It does not
  guarantee `signDataItem` on every version. Require that method at runtime.
- [arweave.app's connector](https://github.com/jfbeats/ArweaveWalletConnector/blob/master/src/browser/Connector.ts)
  needs a runtime URL. Its [direct API](https://github.com/jfbeats/ArweaveWalletConnector/blob/master/src/Arweave.ts)
  exposes `signDataItem` and the [wallet provider](https://github.com/jfbeats/ArweaveWebWallet/blob/master/src/providers/Arweave.ts)
  implements it. The [wallet's RPC layer](https://github.com/jfbeats/ArweaveWebWallet/blob/master/src/functions/JsonRpc.ts)
  checks the [locked connector version](https://github.com/jfbeats/ArweaveWebWallet/blob/master/package-lock.json).
  Its 1.0.2 verifier accepts text and rejects byte arrays. The emulated
  ArConnect namespace lacks the method. The connector
  compares message origins. A transaction path alone cannot identify a trusted
  wallet origin. Supply the HTTPS wallet location at connection time.
- The second pass changed the plan from reusing the payment connection to
  isolating native signing. The payment connection asks for dispatch,
  encryption and token access and assumes an embedded instance. It can
  compete for the same injected global. Neither wallet's message-signing
  shortcut establishes a raw RFC 9421 RSA-PSS/SHA-512 contract.
