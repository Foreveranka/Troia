# Month 3 operations · testnet

Backend: `https://api.troiapay.xyz`; same-origin proxy: `https://troiapay.xyz/api`.
Dedicated service: `troia.service`, bound to loopback port 3108. Systemd restarts failures
and starts on boot. Caddy exposes customer API routes; `/metrics` stays private.

Runtime lives under `/opt/troia/releases`, selected by `/opt/troia/current`. Private environment:
`/etc/troia/backend.env`, root-readable only. It contains the payout operator and escrow keeper,
not the admin/issuer keys. State: `/var/lib/troia/state/<pool>/`. Never replace state with a
fresh directory to repair an error; inspect the existing durable records first.

The previous VPS was unreachable. Its historical database was **not** recovered. The new
server's journal starts from a fresh onchain opening balance. Older October receipt evidence
in this repository remains historical; the new server is not claimed to serve those receipts.
The pool address and test asset remain unchanged. The old payout operator was rotated onchain
before enabling this server, preventing the old instance from resuming authorized payouts.

## Release and rollback

Build workspace packages, then run `node scripts/stage-backend.mjs`. Transfer the generated
public runtime archive separately from a whitelisted environment file. Retain dependency
`src` directories: some packages load JavaScript from there. Do not archive `.env*`, raw
wallet keys or API credentials. Node 24 is used on the server; node:sqlite is required.

Stop `troia` before switching the runtime symlink, preserve state, start it and verify `/healthz`,
a prior receipt and logs. Reverse the symlink to a compatible prior runtime for rollback.
Never restore an old signing sequence or replay an old database against newer funds without
reconciliation. Source/API changes and deployed WASM must remain compatible.

## Recovery points

`troia-backup.timer` runs daily at approximately 03:30 UTC. It briefly stops the sole writer,
archives the complete per-pool SQLite and append-only state together, then restarts the service
using an EXIT trap. `/var/backups/troia/` is root-only; local copies are retained for 14 days.
The backup was executed successfully during this delivery. It causes a brief API interruption.
Copy recovery points off-host as a separate operator task; same-host backups do not survive
loss of the VPS disk.

To restore, stop Troia, preserve the current directory as a separate recovery artifact,
restore a consistent backup, verify ownership, then reconcile onchain outcomes before
resuming submissions. A backup is not permission to resend a different transaction.

## Escrow and refund handling

The dedicated keeper stores signed envelopes before broadcasting. Pending transactions are
resent byte-for-byte. Burned sequences with unobservable results require review. Do not
clear `escrow_actions` to make a stalled transaction disappear.

A return to pool is booked against `CUSTOMER_REFUNDS`; returned principal is held by
`refund-liability:<order>`. No card/IBAN refund is automatically marked paid. Mainnet requires
a provider refund and reconciliation workflow. Do not remove the hold without verified
original-payer repayment and corresponding accounting.

Monitor service logs, `troia_pool_drift_stroops`, pending/review orders, keeper/operator fee
balances and contract TTL. The escrow exposes permissionless `expire`; elapsed time alone
does not execute a transaction. Keeper outages delay returns but cannot redirect them.

## Retired example merchant

The Troia-operated hosted example was disabled after the user selected HareLink instead.
`troia-example-merchant.service` is disabled/inactive, its API key was revoked, and its dedicated
DNS and Caddy route were removed. Existing source and server files remain as a reversible
archive; no order data was deleted. Cardea, Damla, the Troia backend and daily backups remain
active. See [HareLink interoperability evidence and limitations](HARELINK-TESTNET.md).

## HareLink direct checkout

The service release `harelink-native-20261203` enables the bounded extension integration through
`TROIA_HARELINK_SCRIPT` and `TROIA_HARELINK_RELAY_SECRET_PATH`. Only testnet/local-sandbox
configuration is allowed. The relay key is mode 0600 and is distinct from operator/keeper
keys. Its public address is `GB5WTDCZVX5YMSZ2I7CU5DU4E4FCFWBCOJOHFCHV62JBV3S4BWPCSGQ5`.
Bindings and signed transaction state are under the pool's `harelink.db` and `harelink/`
directory. Preserve them across upgrades and never replace an unresolved funding order.
The worker receives only a narrow environment and never simulates the buyer's fiat leg.
See [direct checkout scope and verification status](HARELINK-TESTNET.md).
