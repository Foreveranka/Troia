# HareLink interoperability test

A fresh payment request on the independently operated HareLink deployment was paid with
0.1 test USDC funded through Troia's existing IBAN sandbox checkout.

- [HareLink's verified receipt](https://stellar-paylink-lac.vercel.app/pay/XLeXjL0gAAxx)
- [Final classic payment](https://stellar.expert/explorer/testnet/tx/e6d354727439e4ad57f18a537fa4cbb9df8ff0b86e75f98330d25deec53bb214)
- [Troia pool → dedicated test relay](https://stellar.expert/explorer/testnet/tx/f9c6a12d06cff7788982861e4615b0c5ca3442ae701599e5fe0b30509cf1ceba)
- [Machine-readable evidence](evidence/harelink-testnet.json)

The public HareLink API returned `status: paid`, `verified: true` and the same classic
transaction hash. Its browser page independently rendered **VERIFIED ON STELLAR**.
The recipient's USDC balance increased from 0.2 to 0.3. Only Stellar Testnet funds were used;
the TRY receipt was Troia's explicitly labelled local bank simulator.

## Why an adapter is necessary

HareLink verifies an exact text memo and a classic `Payment` operation. Troia's existing
Soroban pool payout alone is not that transaction format. A successful pool transfer is
therefore not enough to claim a HareLink payment.

This test used a small CLI prototype:

```mermaid
flowchart LR
    A[Troia IBAN simulator] --> B[Verified Soroban pool payout]
    B --> C[Separate test relay account]
    C --> D[Classic USDC Payment with HareLink memo]
    D --> E[HareLink server verifies and marks paid]
```

The relay is distinct from the recipient, operator and keeper. It begins with zero USDC;
Friendbot funds only its test XLM fees. The script verifies the pool's immutable payment
proof before forwarding the funded amount. The receiving account is a Troia-controlled
test wallet; this is a third-party application interoperability test, not an independent
merchant/customer interview or commercial partnership.

Source requirements checked against HareLink's
[verification logic](https://github.com/Tellus-Cooperative/stellar-paylink/blob/main/src/lib/links/verification.ts)
and [verification route](https://github.com/Tellus-Cooperative/stellar-paylink/blob/main/src/app/api/links/%5Bslug%5D/verify/route.ts).

## Historical CLI reproduction

The command below is for the earlier standalone CLI mode, on a backend with the direct HareLink checkout disabled. The current hosted service enables the direct checkout and requires its durable binding; use extension 0.0.3 there instead.

Create a fresh USDC request on https://stellar-paylink-lac.vercel.app/create, using a test
recipient with the canonical test USDC trustline. Then run:

```sh
RUN_HARELINK_TESTNET=1 node scripts/test-harelink.mjs https://stellar-paylink-lac.vercel.app/pay/SLUG
```

Replace the final path with the actual 12-character slug. The fixture enforces the exact
HareLink origin, canonical test asset, non-expired request, generated memo and a maximum
of 0.1 test USDC. It uses the current testnet backend, with `BANK_TRANSFER_MODE=local-sandbox`.
No bank credentials, recipient wallet key or HareLink wallet connection is required.

The dedicated relay secret is an ignored mode-0600 `.env.harelink-test-relay` file.
Private execution state is under ignored `output/harelink-testnet/`. Only one script writer
and one unresolved request are allowed. Re-run the **same** URL to resume; do not create a
replacement Troia order after a timeout. A stopped writer's lock is removed only after
positively verifying its recorded PID is no longer running.

The script persists and fsyncs the signed classic envelope before sending. While live,
retries use those exact bytes. Replacement is allowed only after a positive not-found
lookup, a ledger close time beyond the old maxTime, and matching RPC/Horizon observations
that the sequence is still unspent. A consumed or uncertain sequence stops for review.
The fixture limits such expired-unused replacements to two. HareLink is notified only
with a confirmed classic transaction hash, and its own verifier decides the paid state.

## Direct extension checkout (0.0.3)

The extension now recognizes the original `https://stellar-paylink-lac.vercel.app/pay/<slug>`
page. It asks Troia's backend to fetch and bind the live HareLink request, then displays
Troia's existing card/IBAN banner on that page. HareLink's application is neither copied
nor hosted by Troia. Preparation never starts a payment or simulates a bank receipt.

The backend fixes the original recipient, amount, issuer, memo and deterministic order ID.
A durable capability binds the extension's intent to that request. After the existing
checkout confirms pool funding, a backend-owned worker forwards the exact classic memo
payment and calls HareLink's own verifier. Public status stays `payment_received` until
HareLink confirms the final transaction; the extension then reloads HareLink's own receipt.
An uncertain transfer stops the buyer in `review`; the worker resumes the same persisted
transaction rather than creating another funding order. Bank-review orders are not forwarded.

This remains a bounded **Stellar Testnet** integration: maximum **0.1 test USDC**, one
unresolved request per dedicated relay, explicit local bank sandbox, no real fiat or
mainnet. Escrow acceptance is a separate flow. A relay interruption can strand test USDC
between the pool and recipient; operator review remains required in that case.

Enable only on the existing single-writer testnet service:

```sh
TROIA_HARELINK_SCRIPT=/opt/troia/current/scripts/test-harelink.mjs
TROIA_HARELINK_RELAY_SECRET_PATH=/var/lib/troia/harelink-relay.secret
BANK_TRANSFER_MODE=local-sandbox
```

The packaged worker receives no operator, keeper or PSP credentials. Bindings, signed
transaction state and public evidence live under the existing pool data directory and
are covered by the service's state backup. The service wrapper only recovers stale locks
after the writer PID is positively absent and the service kernel lock is held.

The prepared browser request is [Troia extension test](https://stellar-paylink-lac.vercel.app/pay/Z7fH46qRkijx).
[Live preflight evidence](evidence/harelink-extension-preflight.json) records that the public
proxy prepared the correct request, rejected altered intents and created no funding order.
The request was still pending; the user deferred reloading Chrome for the browser test.

The earlier verified receipt above proves the CLI interoperability run. Browser verification
of the new direct extension flow is pending loading extension 0.0.3 in Chrome. Do not present
that earlier receipt as evidence that the new browser flow was exercised.

The Troia-operated hosted example merchant was disabled, its integration key revoked and
its dedicated DNS/Caddy route removed at the user's request. Its optional local source
fixture remains available for regression work; it is no longer the external demonstration.
