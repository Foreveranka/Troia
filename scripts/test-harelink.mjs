/* global AbortSignal */
// Explicit opt-in, <= 0.1 USDC TESTNET only. No private keys or simulated paid flags sent to HareLink.
import { createRequire } from 'node:module';
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  appendFileSync,
  openSync,
  fsyncSync,
  closeSync,
  renameSync,
  readdirSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { deriveIds } from '../packages/core/dist/index.js';
import { acquireProcessLock } from '../packages/composition/dist/process-lock.js';
import { SorobanRpcAdapter } from '../packages/stellar-client/dist/rpc-adapter.js';
import { withTimeout } from '../packages/stellar-client/dist/net-timeout.js';
import {
  HARELINK_ORIGIN,
  linkSlug,
  validateLink,
  buildRelayPayment,
  validateRelayEnvelope,
} from './harelink-testnet-lib.mjs';
const require = createRequire(new URL('../packages/composition/package.json', import.meta.url));
const {
  Keypair,
  Horizon,
  Asset,
  Operation,
  TransactionBuilder,
  Networks,
  Account,
  Contract,
  nativeToScVal,
  scValToNative,
  rpc,
} = require('@stellar/stellar-sdk');
if (process.env.RUN_HARELINK_TESTNET !== '1')
  throw Error('Set RUN_HARELINK_TESTNET=1 for explicit test-only execution');
const slug = linkSlug(process.argv[2]),
  base = 'https://api.troiapay.xyz',
  dep = JSON.parse(
    readFileSync(process.env.TROIA_DEPLOYMENT_PATH || 'deployment.testnet.json', 'utf8'),
  );
const dir = resolve(process.env.TROIA_HARELINK_STATE_DIR || 'output/harelink-testnet');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const release = acquireProcessLock(dir);
process.once('exit', release);
process.once('SIGINT', () => process.exit(130));
process.once('SIGTERM', () => process.exit(143));
const file = resolve(dir, `${slug}.json`);
let state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
for (const name of readdirSync(dir).filter(
  (n) => /^[A-Za-z0-9]{12}\.json$/.test(n) && n !== `${slug}.json`,
)) {
  const other = JSON.parse(readFileSync(resolve(dir, name), 'utf8'));
  if (!other.verified)
    throw Error('Finish or review the previous relay test before starting another');
}
const horizon = new Horizon.Server('https://horizon-testnet.stellar.org'),
  server = new rpc.Server('https://soroban-testnet.stellar.org');
const headReader = new SorobanRpcAdapter('https://soroban-testnet.stellar.org', Networks.TESTNET);
const sleep = () => new Promise((r) => setTimeout(r, 2000));
async function readOnly(fn) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await withTimeout(fn(), 15000, 'HareLink chain read');
    } catch (e) {
      if (e.response?.status >= 400 && e.response?.status < 500) throw e;
      last = e;
      await sleep();
    }
  }
  throw last;
}
async function request(url, body, headers = {}) {
  const r = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const v = await r.json();
  return { status: r.status, body: v, ok: r.ok };
}
async function api(path, body, headers) {
  const r = await request(base + path, body, headers);
  if (!r.ok) throw Error(`Troia ${path} ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
}
async function getLink() {
  const r = await request(`${HARELINK_ORIGIN}/api/links/${slug}`);
  if (!r.ok || !r.body.ok) throw Error('HareLink request unavailable');
  return r.body.data;
}
function save() {
  const temp = file + '.tmp',
    fd = openSync(temp, 'w', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(state, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, file);
  const d = openSync(dir, 'r');
  try {
    fsyncSync(d);
  } finally {
    closeSync(d);
  }
}
const health = await api('/healthz');
if (
  health.network !== 'stellar-testnet' ||
  health.pool !== dep.troyPool ||
  health.bankTransferMode !== 'local-sandbox'
)
  throw Error('Explicit testnet local bank simulator required');
const link = await getLink();
if (!state) {
  const expected = validateLink(link, slug, dep.usdcIssuer);
  state = {
    expected,
    orderId: `hare-${slug}`,
    startedAt: new Date().toISOString(),
    phase: 'prepared',
    verified: false,
  };
  save();
} else if (!state.verified && link.status !== 'paid') {
  if (JSON.stringify(validateLink(link, slug, dep.usdcIssuer)) !== JSON.stringify(state.expected))
    throw Error('Payment link changed');
}
if (state.verified) {
  console.log('Already verified:', `${HARELINK_ORIGIN}/pay/${slug}`);
  process.exit(0);
}
const expected = state.expected,
  secretPath = process.env.TROIA_HARELINK_RELAY_SECRET_PATH || '.env.harelink-test-relay';
const key = existsSync(secretPath)
  ? Keypair.fromSecret(readFileSync(secretPath, 'utf8').trim())
  : Keypair.random();
if (!existsSync(secretPath)) writeFileSync(secretPath, key.secret(), { mode: 0o600, flag: 'wx' });
if (state.relay && state.relay !== key.publicKey()) throw Error('Relay key changed');
state.relay = key.publicKey();
save();
const walletLedger = process.env.TROIA_WALLET_LEDGER;
if (walletLedger && !readFileSync(walletLedger, 'utf8').includes(key.publicKey()))
  appendFileSync(
    walletLedger,
    `\n- Troia HareLink interoperability relay; Stellar TESTNET only, not prize wallet; ${key.publicKey()}; private file ${secretPath}; ${new Date().toISOString()}.\n`,
  );
let account;
try {
  account = await horizon.loadAccount(key.publicKey());
} catch (e) {
  if (e.response?.status !== 404) throw e;
  const r = await fetch(`https://friendbot.stellar.org?addr=${key.publicKey()}`, {
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw Error('Friendbot unavailable');
  account = await horizon.loadAccount(key.publicKey());
}
const usdc = (b) => b.asset_code === 'USDC' && b.asset_issuer === dep.usdcIssuer;
if (!account.balances.some(usdc)) {
  const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: new Asset('USDC', dep.usdcIssuer) }))
    .setTimeout(120)
    .build();
  tx.sign(key);
  await horizon.submitTransaction(tx);
}
const recipient = await horizon.loadAccount(expected.destination);
if (!recipient.balances.some(usdc))
  throw Error('HareLink destination cannot receive the test asset');
state.recipientBalanceBefore ??= recipient.balances.find(usdc).balance;
save();
if (process.env.HARELINK_PREPARE_ONLY === '1') process.exit(0);
const externalFunding = process.env.HARELINK_FUNDING_MODE === 'external';
let current = await request(`${base}/status/${state.orderId}`);
if (!externalFunding && (!current.ok || current.body.status === 'pending')) {
  const session = await api('/session', {}),
    headers = { 'x-troia-session': session.token };
  const body = {
    orderId: state.orderId,
    destination: key.publicKey(),
    amountStroops: expected.amountStroops,
    assetIssuer: dep.usdcIssuer,
    memoHex: deriveIds(state.orderId, key.publicKey(), BigInt(expected.amountStroops)).memoHex,
    paymentMethod: 'bank_transfer',
  };
  const intent = await api('/intent', body, headers);
  if (intent.bankTransfer?.providerId !== 'troia-sandbox')
    throw Error('Unexpected funding provider');
  state.phase = 'funding_requested';
  save();
  const r = await request(
    `${base}/sandbox/bank-transfer/${state.orderId}/simulate`,
    { sandboxToken: intent.bankTransfer.sandboxToken },
    headers,
  );
  if (!r.ok && r.status !== 409) throw Error('Could not simulate bank receipt');
}
for (let i = 0; i < 70 && !state.fundingReceipt; i++) {
  const status = await api(
    externalFunding ? `/harelink/funding/${state.orderId}` : `/status/${state.orderId}`,
  );
  if (['review', 'failed'].includes(status.status)) throw Error('Troia funding requires review');
  if (status.status === 'completed') {
    const receipt = externalFunding ? status : await api(`/receipt/${state.orderId}`);
    if (!receipt.txHash) throw Error('Confirmed funding receipt missing');
    state.fundingReceipt = receipt;
    state.phase = 'relay_funded';
    save();
    break;
  }
  await sleep();
}
if (!state.fundingReceipt)
  throw Error('Funding still unknown; resume this same test, never replace the order');
const fundingTx = await readOnly(() => server.getTransaction(state.fundingReceipt.txHash));
if (fundingTx.status !== 'SUCCESS') throw Error('Funding not confirmed by RPC');
const id = deriveIds(state.orderId, key.publicKey(), BigInt(expected.amountStroops)).txId;
const read = new TransactionBuilder(new Account(key.publicKey(), '0'), {
  fee: '100',
  networkPassphrase: Networks.TESTNET,
})
  .addOperation(new Contract(dep.troyPool).call('payment', nativeToScVal(Buffer.from(id))))
  .setTimeout(30)
  .build();
const sim = await readOnly(() => server.simulateTransaction(read));
if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw Error('Pool funding proof unavailable');
const fundingProof = scValToNative(sim.result.retval);
if (
  !fundingProof ||
  fundingProof.destination !== key.publicKey() ||
  fundingProof.token !== dep.usdcSacContractId ||
  fundingProof.amount !== BigInt(expected.amountStroops)
)
  throw Error('Funding proof mismatch');
const latest = await getLink();
if (latest.status === 'paid' && latest.transactionHash !== state.classic?.hash)
  throw Error('HareLink already paid by another transaction; do not send again');
if (
  latest.status !== 'paid' &&
  JSON.stringify(validateLink(latest, slug, dep.usdcIssuer)) !== JSON.stringify(expected)
)
  throw Error('HareLink changed after funding: manual review');
if (!state.classic) {
  state.classic = buildRelayPayment(await horizon.loadAccount(key.publicKey()), key, expected);
  state.phase = 'classic_prepared';
  save();
}
let tx = validateRelayEnvelope(state.classic, key, expected);
let confirmed;
for (let i = 0; i < 70; i++) {
  try {
    confirmed = await readOnly(() => horizon.transactions().transaction(state.classic.hash).call());
  } catch (e) {
    if (e.response?.status !== 404) throw e;
  }
  if (confirmed) {
    if (!confirmed.successful) throw Error('Classic payment failed: review funded relay');
    break;
  }
  const head = await headReader.latestLedger();
  if (head.closeTimeUnix > state.classic.maxTime) {
    const rpcAccount = await headReader.readAccountSeq(key.publicKey());
    if (!rpcAccount.exists || BigInt(rpcAccount.seq) >= BigInt(state.classic.sequence))
      throw Error('Classic hash unavailable with a consumed or unknown sequence: manual review');
    const source = await horizon.loadAccount(key.publicKey());
    if (source.sequenceNumber() !== rpcAccount.seq)
      throw Error('Horizon and RPC sequence observations disagree: no replacement');
    state.expiredUnusedAttempts ??= [];
    if (state.expiredUnusedAttempts.length >= 2) throw Error('Fixture retry budget exhausted');
    state.expiredUnusedAttempts.push({
      ...state.classic,
      observedLedgerCloseTime: head.closeTimeUnix,
      observedAccountSequence: source.sequenceNumber(),
    });
    // Hash was positively absent above, the ledger passed maxTime, and the sequence is unspent.
    state.classic = buildRelayPayment(source, key, expected);
    save();
    tx = validateRelayEnvelope(state.classic, key, expected);
    continue;
  }
  // Re-sends only the SAME persisted bytes. A network timeout does not authorize a new payment.
  try {
    await horizon.submitTransaction(tx);
  } catch (e) {
    if (
      e.response?.status === 400 &&
      e.response?.data?.extras?.result_codes?.transaction !== 'tx_bad_seq'
    )
      throw e;
  }
  await sleep();
}
if (!confirmed) throw Error('Classic outcome unknown; resume the exact persisted transaction');
const payments = (
  await horizon.payments().forTransaction(state.classic.hash).call()
).records.filter((o) => o.type === 'payment');
if (
  confirmed.memo_type !== 'text' ||
  confirmed.memo !== expected.memo ||
  !payments.some(
    (p) =>
      p.from === key.publicKey() &&
      p.to === expected.destination &&
      p.asset_code === 'USDC' &&
      p.asset_issuer === dep.usdcIssuer &&
      p.amount === expected.amount,
  )
)
  throw Error('Classic transaction fields do not match request');
state.phase = 'classic_confirmed';
save();
let verdict;
for (let i = 0; i < 5; i++) {
  verdict = await request(`${HARELINK_ORIGIN}/api/links/${slug}/verify`, {
    transactionHash: state.classic.hash,
  });
  if (verdict.ok && verdict.body.ok && verdict.body.data?.verified) break;
  if (verdict.body.error?.code !== 'TRANSACTION_NOT_FOUND')
    throw Error(`HareLink rejected the payment: ${JSON.stringify(verdict.body)}`);
  await sleep();
}
const final = await getLink();
if (
  !verdict?.body.data?.verified ||
  final.status !== 'paid' ||
  final.transactionHash !== state.classic.hash
)
  throw Error('HareLink did not confirm paid; do not send a replacement');
state.verified = true;
state.phase = 'harelink_verified';
save();
const after = await horizon.loadAccount(expected.destination);
const proof = {
  verifiedAt: new Date().toISOString(),
  network: 'Stellar Testnet',
  hareLinkUrl: `${HARELINK_ORIGIN}/pay/${slug}`,
  implementation:
    'CLI interoperability prototype; dedicated relay makes a classic Payment with HareLink text memo after verified Troia pool funding. This is not native extension support or an escrow acceptance run.',
  fundingMethod: 'Troia local IBAN simulator; 50 test TRY per test USDC; no real fiat',
  request: expected,
  relay: key.publicKey(),
  troiaFundingReceipt: state.fundingReceipt,
  classicPaymentHash: state.classic.hash,
  hareLinkVerification: verdict.body,
  finalLink: final,
  recipientBalanceBefore: state.recipientBalanceBefore,
  recipientBalanceAfter: after.balances.find(usdc).balance,
};
const proofFile = process.env.TROIA_HARELINK_STATE_DIR
  ? resolve(dir, `${slug}.evidence.json`)
  : 'docs/evidence/harelink-testnet.json';
if (!process.env.TROIA_HARELINK_STATE_DIR) mkdirSync('docs/evidence', { recursive: true });
writeFileSync(proofFile, JSON.stringify(proof, null, 2) + '\n', { mode: 0o600 });
console.log(
  'PASS: HareLink independently verified PAID',
  proof.hareLinkUrl,
  'classic tx:',
  proof.classicPaymentHash,
);
