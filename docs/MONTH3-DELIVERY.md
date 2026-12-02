# Month 3 delivery · Stellar Testnet

Three deliverables implement the agreed merchant integration and time-limited escrow scope.
The four-week plan below maps the completed engineering work; it does not claim four weeks
of elapsed work or an independently operated merchant partnership.

| Planned period | Delivered work                                                                                         | Verification                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Week 1         | Merchant wallet authentication, server-side order API, fixed amount/payee/deadline and hosted checkout | Single-use signatures, key revocation, immutable fields and reference replay tests                                  |
| Week 2         | Soroban escrow, original-pool funding proof, merchant acceptance and permissionless expiry             | Rust authorization, amount, boundary, replay and concurrent-order accounting tests; deployed testnet contract       |
| Week 3         | Existing card and IBAN funding integration; extension states and receipts; dedicated durable keeper    | HTTP integration tests; live IBAN funding, acceptance and expiry transactions                                       |
| Week 4         | HareLink interoperability test, restart/backup verification, documentation and reproducible evidence   | HareLink verified receipt via CLI adapter, retained receipts, refund reservation, zero pool drift, automated checks |

## Deliverable 1 — Merchant integration kit

- [Merchant panel](https://troiapay.xyz/merchant)
- [HareLink verified test receipt](https://stellar-paylink-lac.vercel.app/pay/XLeXjL0gAAxx) and [adapter scope](HARELINK-TESTNET.md)
- [Integration guide](merchant-integration.md) and [complete example server](../scripts/example-merchant.mjs)
- Authentication requires a wallet signature. Order creation fixes the authenticated payee,
  amount, issuer, reference and deadline. Removing the capability cannot downgrade a managed
  order into a direct legacy payout. API keys stay server-side and expire after 30 days.
- The hosted Troia example merchant has been retired. HareLink is the external application tested; the payment used a dedicated test relay and Troia-controlled recipient, not a customer pilot. Extension 0.0.3 and a backend worker now add bounded direct HareLink checkout; browser verification is pending reloading the extension.

## Deliverable 2 — Time-limited Soroban escrow

Contract: `CDNK7GT7NDBAUY64CGFDUAHP3GXCCXKKD5CWH7LCYN6O3ERSH6PTN6IE`.

TroyPool's additive payment proof binds each funding ID to its exact token, destination and
amount. The keeper can attribute only an already confirmed pool payment. A registered
merchant signature releases funds before the deadline. At or after the deadline, anyone may
return funds only to the original pool. Contract storage prevents replay.

- [Contract deployment](https://stellar.expert/explorer/testnet/tx/0ae988d69646550f485838699cd4d43e62e2432357d8632e067e64e81f89a249)
- [Pool upgrade](https://stellar.expert/explorer/testnet/tx/d4392b4fc779ac0e4ee14bba176731c497de41f55783eec74446d44114738d08)
- [Contract source and tests](../contracts/troia_escrow/src/)

## Deliverable 3 — Integrated checkout, recovery and evidence

The extension forwards the managed payment capability and distinguishes funding received,
merchant acceptance pending, merchant settlement and return to pool. A funding transaction
is never presented as merchant settlement. Its receipt contains the release transaction.

- [TROY card sandbox → escrow → merchant acceptance evidence](evidence/month3-card.json)
- [IBAN → escrow → merchant acceptance evidence](evidence/month3-accept.json)
- [IBAN → escrow → expired return evidence](evidence/month3-expire.json)
- [Independent contract reads and transaction confirmation](evidence/month3-chain-verification.json)
- [HareLink classic-memo interoperability evidence](evidence/harelink-testnet.json)
- [VPS restart, refund reservation and backup evidence](evidence/month3-operations.json)
- [Deployment details](DEPLOYMENTS.md) and [operations runbook](MONTH3-OPERATIONS.md)

The expiry run crossed a backend restart, then completed from durable state. A subsequent
consistent backup restarted the writer and preserved completed receipts and a 0.1-USDC
refund-liability reservation. The accounting drift was zero at verification.

Reproduce only with an explicit testnet opt-in:

```sh
RUN_MONTH3_TESTNET=1 node scripts/test-month3.mjs accept
RUN_MONTH3_TESTNET=1 node scripts/test-month3.mjs expire
node scripts/verify-month3-chain.mjs
```

These commands create a dedicated local test merchant key in an ignored mode-0600 file.
They use test funds only. Do not create a replacement order after an unknown outcome:
inspect the durable order, then use `RUN_MONTH3_TESTNET=1 node scripts/test-month3.mjs resume`.

## Current environment boundaries

The former external mock anchor hostname does not resolve as of this delivery. Its adapter
remains available, but the hosted demo explicitly uses `BANK_TRANSFER_MODE=local-sandbox`:
a durable simulated TRY receipt and a fixed conversion of 1 test USDC = 50 test TRY.
No bank transfer or external anchor credit is claimed. The USDC funding, locking, release
and expiry legs execute on Stellar Testnet. Card processing uses iyzico sandbox. A fresh checkout using iyzico’s published TROY test card completed both escrow funding and merchant acceptance; no live card was used.

Live card pricing retains a three-exchange quorum. BtcTurk's timestamped direct USDC/TRY
order book was added because Bybit's USDTTRY endpoint reports an unsupported market.
The latest-ledger observer reads validated JSON head fields to tolerate newer protocol SCP
extensions that SDK 15 cannot decode; it does not weaken settlement confirmation.

No real fiat, mainnet, automatic card/IBAN refunds, delivery arbitration or independent
security audit is included. USDC returning to the pool creates a customer refund liability;
it does not mean the customer received TRY. Human customer interviews and fresh user-test
recordings must describe actual sessions; this engineering evidence does not manufacture them.
