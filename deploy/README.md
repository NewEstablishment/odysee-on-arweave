# Beta deployment

`deploy/beta.sh` puts the application on one Linux host. The HyperBEAM node,
Meilisearch and the upload search worker listen on loopback only. Caddy listens
on ports 80 and 443 and proxies HTTPS to the node. The script deploys whatever
commit it is given.

## What has been run

On a development Mac (18 cores, 128 GB), with `--local`, from a clean clone:
`fetch`, `build`, `config`, `index`, `services`, `ui`, `check`, a second run of
every stage, and an update to another commit. The application was then opened
in a browser from that node: home page, search, and a video that played. The
times and sizes below are from there.

Not run anywhere yet: everything that needs Linux. That is the tool install of
the `toolchain` stage, the service user, the systemd units, the binding of the
node to loopback, and the whole `caddy` stage. Expect the first host to find
mistakes in those.

## What you need

- A host with x86_64, Debian 12 or Ubuntu 22.04 or later, and `sudo`.
- 16 GB of memory and 40 GB of free disk. The index load used 11.3 GB of memory
  at its peak on the Mac; Meilisearch takes less when less is there, and that
  has not been measured. On disk: 9.8 GB of search database, 3 GB of build
  trees and package caches, and the tools.
- TCP ports 80 and 443 reachable from the internet. If the host's provider has
  a firewall in front, open them there: the script does not touch any firewall.
  Outgoing HTTPS must work.
- A public name for the host. See "HTTPS without a domain".
- This repository on the host: a clone (`sudo apt-get install -y git` first),
  or a copy that includes `.git`.
- The search index, as a Meilisearch dump made by Meilisearch 1.60.1
  (`curl -X POST http://127.0.0.1:7700/dumps` where the index lives; the file
  appears in that Meilisearch's dump directory). The dump made for this beta
  is `20261212-224130555.dump`: 419,573,838 bytes, 649,635 documents, SHA-256
  `68eb51f563782ca1772f4bfd17dd5a9b1c7219b00a205f4e663a74fe041a10b6`.

The script does not touch the firewall, routes, DNS, SSH or any service it did
not install. It stops rather than take port 80 or 443, the node's port or
Meilisearch's port from something else.

## Deploy

```sh
sudo deploy/beta.sh --name NAME --index-file /path/to/20261212-224130555.dump --ref COMMIT all
```

`--ref` is the branch, tag or commit to deploy; without it, the commit checked
out in this repository. The deployed commit does not have to contain
`deploy/`. Everything goes under `/opt/odysee` (`--prefix`). The node listens
on 127.0.0.1:8734 and Meilisearch on 127.0.0.1:7700 (`--node-port`,
`--meili-port`). `--name`, the ports and `--acme-email` are remembered, so
later commands need only the stage.

`all` runs these stages in this order. Each can be run alone and again:
`sudo deploy/beta.sh STAGE`.

| Stage | What it does | How to check it | Measured |
| --- | --- | --- | --- |
| `toolchain` | apt packages for building; Erlang/OTP 28.5 from source, Rust 1.95.0, rebar3 3.27.0, Node.js 22.22.3, pnpm 10.33.0, Meilisearch 1.60.1 and Caddy 2.11.9 from their publishers, each checked against a pinned SHA-256, into `/opt/odysee/toolchain` | it ends with the list of versions | not on Linux; the Erlang/OTP build will be the long part |
| `fetch` | checks the commit out in `/opt/odysee/app`, owned by the service user `odysee` | `cat /opt/odysee/state/deployed-ref` | 1 s |
| `build` | `rebar3 get-deps`, `rebar3 compile` | both commands finish without errors | unmeasured on stock v0.11.1 |
| `config` | writes `/opt/odysee/etc/node.json` from the commit's `config.json`: port, public name, Meilisearch address and key | `sudo jq '."node-host", .port' /opt/odysee/etc/node.json` | under 1 s |
| `index` | loads the dump into `/opt/odysee/data/meili/data.ms` and creates the two API keys | it prints the document count: 649,090 for the dump above | 85 to 100 s |
| `services` | starts `odysee-meilisearch`, `odysee-node`, `odysee-search-worker`; enabled at boot, restarted when they fail | `systemctl status 'odysee-*'`; `ss -ltn` shows `0.0.0.0%lo:8734` and `127.0.0.1:7700` | 16 s |
| `ui` | `pnpm install`, stores the homepage inputs on the node, builds the manifest with their IDs, publishes it to the node, prints the application's address | `curl -so /dev/null -w '%{http_code}\n' http://127.0.0.1:8734/$(cat /opt/odysee/state/manifest-id)/` prints 200 | 90 to 120 s |
| `caddy` | starts `odysee-caddy` on 80 and 443 for `NAME`; `/` redirects to the application | `curl -I https://NAME/` answers 302 to the application's address | not run |
| `check` | real requests, listed below | every line says `ok` | up to 10 min |

`check` asks Meilisearch for the document count and makes sure it refuses a
request with no key; searches for "bitcoin" through the node and reads the
first hit's claim; fetches the application's index page; asks for the current hour's
homepage and checks that it is complete and names the published plan. It stores
one signed test item as the page stores a write; lists
every TCP port the service user listens on and fails if one other than 80 and
443 is not loopback only; then repeats the index page and the write through
Caddy under the public name.

`index` also removes the documents that the source node wrote to the index
from its own store (545 in the dump above): they point at messages this node
does not have.

Also: `status` shows what is deployed and running, `stop` stops the node and
the worker, `stop-all` stops all four services. Stopped services start again at
the next boot; `systemctl disable` them to prevent that.

## HTTPS without a domain

The page verifies and encrypts with Web Crypto, which a browser offers only in a
secure context, so the application needs HTTPS, and a certificate needs a name. With only a public address, say 203.0.113.5:

- **A wildcard DNS name.** `--name 203.0.113.5.sslip.io` (or `.nip.io`). These
  services answer any such name with the address inside it, and Caddy gets an
  ordinary certificate for the name. It depends on ports 80 and 443 being
  reachable from the certificate authority; on the DNS service, which is run
  by a third party and decides where the name points; and on the authority's
  weekly allowance for the service's domain, which all its users may share.
  If issuance is refused, `journalctl -u odysee-caddy` says so and Caddy keeps
  trying. Pass `--acme-email` so that it can also try ZeroSSL. This is the
  option the script is built for.
- **A tunnel** (Cloudflare Tunnel, ngrok, Tailscale Funnel). The provider gives
  the name and the certificate, and its client on the host connects outwards,
  so no incoming port is needed. It depends on an account with the provider, on
  its client, which this script does not install, and on the provider reading
  the traffic in clear. Run every stage except `caddy`, with `--name` set to
  the tunnel's name, and point the tunnel at `http://127.0.0.1:8734`. The node
  then sees every visitor as one address and rate-limits them together, and
  `/` does not redirect to the application. Not tried.
- **The bare address.** `--name 203.0.113.5`. Caddy signs the certificate
  itself, and every browser warns until its user accepts it. It depends on
  nothing else. Good enough for a first look by the person deploying; not for
  testers. Not tried. (Let's Encrypt has begun to issue short-lived
  certificates for bare addresses; the script does not ask for one.)

When a real name points at the host:
`sudo deploy/beta.sh --name beta.example.com config services caddy check`.

## Logs

```sh
journalctl -u odysee-node -f      # also odysee-meilisearch, odysee-search-worker, odysee-caddy
```

The index load writes `/opt/odysee/data/meili/load.log`. A failed tool build
leaves its logs in `/opt/odysee/toolchain/.work`.

Until somebody uploads something, the worker logs `Upload discovery failed
(404)` every interval: the node is telling it that there are no uploads.

## Secrets

All are created on the host and stay there.

- `/opt/odysee/app/hyperbeam-key.json`: the node's key, mode 0600, written by
  the node at its first start. `/opt/odysee/app/cache-*` are its stores;
  `cache-mainnet/priv` holds the wallets of signed-in users. The script never
  overwrites or deletes these, and refuses a commit that tracks files at those
  paths. They are the deployment's identity and data: back them up.
- `/opt/odysee/etc/meilisearch.env`: the Meilisearch master key, readable by
  root and the service user only. Never regenerated.
- `/opt/odysee/etc/node.json` and `worker.env` hold two keys derived from it.
  The node's key may search and add documents in the one index; the worker's
  may read, add and delete documents and change settings there. The node
  publishes its whole config at `/~meta@1.0/info`, its Meilisearch key
  included, which is why that key can do so little.
- `/opt/odysee/data/caddy`: certificates and their keys.

## Update to a new commit

Bring the new commit into this repository (`git fetch`, or copy it), then:

```sh
sudo deploy/beta.sh stop
sudo deploy/beta.sh --ref COMMIT fetch build config services ui check
```

The application is down from `stop` until `services` is done (20 s here, plus
the build), and the UI is published under a new address, to which `/` then
redirects. The node's key, its stores and the search database are kept. If the
new commit pins another kernel revision and `build` fails, remove
`/opt/odysee/app/_build`, which holds build output only, and run `build`
again; that case has not been tried.

## Remove

```sh
sudo deploy/beta.sh stop-all
sudo systemctl disable odysee-caddy odysee-search-worker odysee-node odysee-meilisearch
sudo rm /etc/systemd/system/odysee-{caddy,search-worker,node,meilisearch}.service
sudo systemctl daemon-reload
sudo rm -rf /opt/odysee     # the node's key, its stores and the search database go with it
sudo userdel odysee
```

The apt packages stay. They are listed in `APT_PACKAGES` at the top of the
script.

## Trying it on a development machine

```sh
deploy/beta.sh --local --prefix DIR --node-port 19150 --meili-port 19151 \
    --name beta.example.test --index-file /path/to/the.dump all
deploy/beta.sh --local --prefix DIR stop-all
```

`--local` runs as the calling user, with no service user, systemd or Caddy. It
needs Erlang/OTP, rebar3, Rust and Meilisearch at the pinned versions on
`PATH` and installs only Node.js and pnpm, under `DIR`. The processes run in
the background with their logs in `DIR/log`. On macOS the node listens on
every interface, as it does in development.

## Not covered

- The holes of the deployed commit. At `38daba5` the config allows the node's
  relay to connect to 127.0.0.1, where Meilisearch listens, and the node
  publishes its Meilisearch key. `config` warns when it sees that allowance.
  Deploy a commit that has the fixes.
- Backups, monitoring, more than one host.
- New legacy content. The index is the dump's point in time; the importer that
  fills it does not run on the host.
- Deep links. The application's address is `https://NAME/<manifest id>/`, and
  pages inside it are `#/` routes.
