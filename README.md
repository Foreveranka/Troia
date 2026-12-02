# Troia

**Documentation:** https://troia-docs.vercel.app

Troia is a Chrome extension for Troy cardholders who encounter online merchants that do not accept their card network. At supported Stellar/USDC checkouts, the customer pays in Turkish lira with a Troy card and the merchant receives USDC on Stellar.

The current prototype uses sandbox card payments and Stellar Testnet. Settlement is custodial: the operator pays merchants from a pre-funded USDC pool and replenishes it manually. Troia does not make Troy accepted at every merchant; a supported Stellar checkout is required.

> _"A settlement layer that makes every lira accountable hash-by-hash — it never silently loses money;
> the one irreversible loss bucket (`LossReview`) is surfaced, never hidden."_ Honest proof boundary:
> **`signed ≠ settled`** (see [`docs/RECONCILIATION.md`](docs/RECONCILIATION.md)).

## Try Troia

- **Install Troia:** https://troia-extension.vercel.app
- **Interactive demo:** https://troia-demo-store.vercel.app
- **Current contracts and chain evidence:** [DEPLOYMENTS.md](docs/DEPLOYMENTS.md)
- **Setup, architecture and operator runbook:** [JURY-READINESS.md](docs/JURY-READINESS.md)

Troia is a Chrome extension with card and IBAN merchant checkout, plus a separate own-wallet deposit/withdrawal panel. Card checkout uses iyzico sandbox; IBAN checkout uses TR Mock Anchor. After server-side payment verification, the merchant receives USDC from the testnet pool automatically. Own-wallet transfers use Freighter through a narrow approval helper.

**Testnet preview:** the backend runs on a dedicated VPS service at https://api.troiapay.xyz, with persistent orders/journals and automatic process recovery. Card and IBAN merchant settlement have onchain evidence. The bank leg is simulated; this is not a BiLira production integration. No real card/bank payments or goods are involved. See [Month 2 delivery](docs/MONTH2-DELIVERY.md), [live evidence](docs/DEPLOYMENTS.md), and [operator runbook](docs/JURY-READINESS.md).

## Where to start

**New here? Read in this order:**

1. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) **§1–2** — system context, then the settlement ordering (the money-safety heart).
2. Same doc, **§3 (Package layout)** + **§7 (Invariants)** — what the pieces are, and the rule each one upholds.
3. [`packages/core/src/state-machine.ts`](packages/core/src/state-machine.ts) alongside **§4 (State machine)** — the code next to its spec.

**Month 3:** [Merchant panel](https://troiapay.xyz/merchant) · [verified HareLink test](https://stellar-paylink-lac.vercel.app/pay/XLeXjL0gAAxx)
· [integration guide](docs/merchant-integration.md) · [delivery and transaction proofs](docs/MONTH3-DELIVERY.md).
Managed orders now support time-limited Soroban escrow: merchant signature releases USDC before the deadline;
expiry returns it to the original funding pool. The IBAN demo uses an explicitly labelled local simulator;
real fiat refunds and mainnet are outside this release.
The [HareLink interoperability test](docs/HARELINK-TESTNET.md) passed through a CLI classic-memo relay;
Extension 0.0.3 now adds direct checkout on the original HareLink page; the guide records browser verification status and testnet limits.

**Which doc do I need?**

| I want to…                                 | Read                                                                 |
| ------------------------------------------ | -------------------------------------------------------------------- |
| evaluate this in 5 minutes                 | [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md), then run `just verify` |
| clone and run it live                      | [`docs/LIVE_SMOKE.md`](docs/LIVE_SMOKE.md)                           |
| install & use the browser extension        | [`docs/EXTENSION.md`](docs/EXTENSION.md)                             |
| understand the trust model (`just verify`) | [`docs/RECONCILIATION.md`](docs/RECONCILIATION.md)                   |
| understand the design                      | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)                       |
| see the known engineering gaps             | [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md)                       |
| see the scope / testnet boundaries         | [`docs/SCOPE_AND_LIMITATIONS.md`](docs/SCOPE_AND_LIMITATIONS.md)     |
| find deploy addresses & live proofs        | [`docs/DEPLOYMENTS.md`](docs/DEPLOYMENTS.md)                         |

## Verify it yourself

You do not have to trust our verdicts. Clone it, `pnpm install`, and run three checks that need **no keys, no
network, and no live services** — the network is patched to throw and the attempt count is asserted to be zero.
The verifier never trusts the report's own signer field: it re-derives every signature against an operator key
supplied from **outside** the report, so a report that names and self-signs with an attacker's key cannot pass.
`just verify` / `just verify-tampered` prove that re-derivation and the tamper-catch on a deterministic demo corpus;
`just verify-live` re-derives a **real testnet payout** pinned to Troia's canonical operator (the committed
[deployment record](docs/DEPLOYMENTS.md) — the code fails any report naming a different key). None of them query
Horizon, so for that real payout open its `tx_hash` on the explorer to confirm it landed (`signed ≠ settled`):

```bash
just verify           # an honest reconciliation report re-derives from its embedded evidence
just verify-live      # so does a report from a REAL testnet payout — even after a testnet reset
just verify-tampered  # a forged report is caught by re-derivation, not merely rejected
```

The last one is the point: the verifier recomputes every verdict and ignores what the report claims, so a report
that lies about its own outcome cannot pass. A real `pay()` has settled USDC pool → merchant on testnet — see
[`docs/DEPLOYMENTS.md`](docs/DEPLOYMENTS.md).
`just ci` runs the full gate — every suite this repo owns.

The **live stack** (backend + storefront + extension) settles on the deployment's own operator/issuer keys, which
are never shared: the on-chain `pay()` is authorized by the operator's key behind the backend, and any other key
fails its `require_auth()`. While the stack runs only on the operator's own machine, a reviewer reproduces the proof
offline (above) and **watches** the live runs via [`docs/DEPLOYMENTS.md`](docs/DEPLOYMENTS.md); once it is publicly
deployed, a reviewer can drive the hosted storefront directly — the settlement is still authorized by the operator's
key behind the backend, never the reviewer's. To stand up your own testnet deployment instead, see
[`docs/LIVE_SMOKE.md`](docs/LIVE_SMOKE.md).

## Toolchain

- Node 22, pnpm 11
- Rust 1.95, `wasm32v1-none` target, stellar CLI 26.0.0
- `just` (task runner)

## Commands

| Command               | What                                                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `just ci`             | The full gate — every suite, nothing skipped (a subset of GitHub Actions: CI additionally diffs the committed recon fixture for regeneration honesty and does a release wasm build) |
| `just build`          | Build all TypeScript packages (this, not `just test`, typechecks)                                                                                                                   |
| `just test`           | The packages Vitest suite only — no typecheck, no extension, no Rust                                                                                                                |
| `just lint`           | ESLint over the workspace                                                                                                                                                           |
| `just format`         | Prettier write                                                                                                                                                                      |
| `just contract-build` | `stellar contract build` (Soroban wasm)                                                                                                                                             |
| `just verify`         | Offline, network-blocked reconciliation proof (see [`docs/RECONCILIATION.md`](docs/RECONCILIATION.md))                                                                              |
| `just preflight`      | Smoke every live dependency (operator fees, pool USDC, oracle, iyzico) before a run                                                                                                 |
| `just serve`          | Stand up the backend for the end-to-end live-smoke — a real charge driving a real `pay()` (see [`docs/LIVE_SMOKE.md`](docs/LIVE_SMOKE.md))                                          |
| `just fund`           | Verify the one deployed pool and re-wire the apps to it; never deploys another                                                                                                      |
| `just bootstrap`      | Deploy the pool (first time, or after a testnet reset) — refuses while a live pool is recorded (see [`docs/DEPLOYMENTS.md`](docs/DEPLOYMENTS.md))                                   |
| `just demo`           | Full live demo: real testnet payouts → a recon-report → offline verify (one order a deliberate mismatch the reconciler catches)                                                     |

**Paying in the demo:** the iyzico **sandbox** hosted form takes valueless test cards (no real money). Troy cards
(all succeed): Akbank `9792072000017956`, QNB `9792023757123604` / `9792020000000001` / `9792030000000000`,
Vakıfbank `6500528865390837` / `6501700194147183`. Any future expiry (e.g. `12/30`), any 3-digit CVC. The **3DS
OTP is shown in parentheses on the verification screen** — enter what it displays. Decline (fail-closed path):
Visa `4111111111111129`. Full list: [iyzico test cards](https://docs.iyzico.com/en/add-ons/test-cards).

## Secret boundary

Secrets live **only** in local ignored environment files (`.env` or `.env.anchor`); the repo carries `.env.example` placeholders and nothing else that
is secret. It does carry `deployment.testnet.json` — the five **public** identifiers of the one deployment
(issuer, USDC asset contract, `TroyPool`, operator, admin) plus the backend URL and storefront origins, the same
identifiers published in
[`docs/DEPLOYMENTS.md`](docs/DEPLOYMENTS.md). An offline test asserts it holds no secret seed. `NetworkConfig` (in `packages/config`) holds **non-secret** values only — RPC url, network passphrase,
contract/SAC addresses, and public G-addresses. Any network-specific literal outside `packages/config` is a
bug and is caught by a guard test.

## Status

The extension, public introductory site, separate shopping demo, backend and Soroban pool are implemented for **Stellar Testnet**. A live iyzico sandbox checkout was settled onchain to the merchant using the same Circle testnet USDC as TR Mock Anchor. Pool funding is manual. SQLite orders, reservations, sequence state and append-only accounting survive process restarts.

The static sites are public. TR Mock Anchor's IBAN merchant flow passed end to end on 16 October 2026, including independent testnet receipt checks and merchant settlement. The backend has moved from the development computer to a persistent VPS service with HTTPS, automatic restart and preserved settlement state. See [IBAN test evidence](docs/evidence/iban-sandbox-2026-10-16.json), [deployment evidence](docs/DEPLOYMENTS.md) and [jury runbook](docs/JURY-READINESS.md).

This is not a mainnet launch or a complete security audit. External provider onboarding, production operations, cross-device withdrawal recovery, load/soak testing and compliance remain outside the testnet preview. Older architecture notes may describe the self-issued/mint simulation; current operation is explicitly manual funding with an external testnet issuer.

### IBAN ile alışveriş ödemesi (TR Mock Anchor sandbox)

Eklentinin **IBAN ile ödeme** girişi ve ödeme çubuğundaki **Banka transferi** seçeneği,
TL havalesini bir satıcıya Stellar USDC teslimatıyla eşleştirir. Kendi cüzdanına
anchor yatırma/çekme ekranından ayrı bir alışveriş akışıdır.

TR Mock Anchor adaptörü, anchor'ın gerçek sandbox IBAN'ını ve sipariş açıklamasını
gösterir. Test havalesi simüle edilir; USDC girişi zincirden doğrulanınca mevcut havuz
satıcıya testnet USDC gönderir. Havuz fonlaması manueldir. **Gerçek TL göndermeyin.**
Varsayılan ayar kapalıdır; test sürümü `BANK_TRANSFER_MODE=tr-mock-anchor` ile açılır.
Üretim sağlayıcısı bağlantısı sonraki aşamadır. API sözleşmesi, etkinleştirme ayarları
ve doğrulama koşulları için [banka transferi entegrasyonu](docs/bank-transfer-integration.md).
