# Merchant integration · Stellar Testnet

Troia supports iyzico card sandbox and simulated TRY bank transfers. Verified
funding moves Circle testnet USDC from TroyPool into TroiaEscrow. Merchant acceptance
releases USDC; expiry returns it only to the original TroyPool.

This is not real fiat processing, delivery verification or automatic fiat refunds.

The hosted IBAN demo currently uses the explicit local simulator (the former external mock
anchor hostname is unavailable). It records a simulated bank receipt at a fixed conversion
of 1 test USDC = 50 test TRY; it does not claim a bank API or external anchor credit.
The downstream USDC transactions are real Stellar Testnet transactions.

## Connect

Open https://troiapay.xyz/merchant with Freighter on Stellar Testnet. The merchant
wallet must exist and have the USDC trustline from deployment.testnet.json.

Login uses a short-lived, single-use, domain-bound transaction challenge. Its
sequence is zero; it is signed for authentication and never submitted onchain.
This is Troia wallet authentication, not SEP-10 interoperability. The first version
requires the wallet's own Ed25519 key; multisig merchant login is not supported.

Copy the integration key to your server's TROIA_MERCHANT_API_KEY secret. It expires
after 30 days and is revoked by logout. It permits creating and reading orders;
acceptance additionally requires the merchant wallet's onchain signature. Never
put the key in HTML, browser JavaScript, screenshots or a public repository.

## Create an order from your server

POST https://troiapay.xyz/api/merchant/orders with an Authorization Bearer header.
The JSON body contains reference (unique within your merchant), title,
amountStroops (an integer string; 1000000 is 0.10 USDC), acceptanceSeconds (60–86400).
The maximum amount is 500 test USDC. The authenticated wallet determines the payee.
Redirect the customer to checkoutUrl from the response. The hosted checkout passes
the order details to the Chrome extension automatically.

A repeated reference with the same amount returns the existing order, keeping its
original title and deadline. A different amount returns 409 ReferenceConflict.
The merchant server must decide prices; do not trust browser-provided amounts.

The checkout capability is a shareable payment link. Avoid publishing it alongside
private order information. Customers cannot replace its amount, merchant, asset
issuer or deadline. The extension runs on the hosted Troia checkout, so the merchant
does not have to grant it access to the entire merchant website.

## Accept and verify

Use the panel to accept before the displayed deadline. Troia prepares an accept
invocation and Freighter signs it as the registered merchant. Acceptance at or
after the deadline fails onchain. The keeper submits expiry transactions; time
passing alone never executes a contract.

Your server polls authenticated GET /merchant/orders and finds its reference.
Only completed means the merchant has received USDC. payment_received and
awaiting_acceptance are not fulfillment approval. The receipt links the confirmed
acceptance transaction. Polling is supported; webhooks are outside this initial kit.

States: pending, processing, payment_received, awaiting_acceptance, completed,
expired_returned, failed, review.

Expiry returns USDC only to the original funding pool. It does not refund TRY to
a card or IBAN. Troia records an outstanding customer refund liability and keeps
returned principal unavailable for new orders. A provider refund and reconciliation
process is required before real-fiat use.

## Optional local example

Set TROIA_MERCHANT_API_KEY and run node scripts/example-merchant.mjs. Open
http://127.0.0.1:5180. Its server creates a fixed-price order and redirects to Troia.
TROIA_API_URL can point at a local test backend.

The former hosted version is disabled. This remains an optional local integration fixture.
For the external application trial, see the [HareLink test and its CLI-only scope](HARELINK-TESTNET.md). See the script for the complete server-side request.

## Recovery

The private per-pool merchant.db stores orders, hashed API keys, challenges and
keeper envelopes. Back it up together with orders.db and the append-only journals.
Keeper envelopes are written before broadcast and resent byte-for-byte while live.
Onchain state is read back before advancing the public order. An expired envelope
with a burned but unobservable sequence is quarantined instead of recreated.

The keeper has a separate fee account, preventing collisions with payout sequences.
Protect both keys. Testnet resets, exhausted fee accounts and archived contract
entries can stop processing. Monitor logs and extend/restore contract storage with
Stellar tooling. Pending fiat refunds require operator handling; no refund is
reported as paid merely because USDC returned to the pool.
