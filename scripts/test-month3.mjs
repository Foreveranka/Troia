// Explicit live TESTNET evidence. Never real fiat; simulator observation + real Soroban transactions.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { deriveIds } from '../packages/core/dist/index.js';
const require = createRequire(new URL('../packages/composition/package.json', import.meta.url));
const {
  Keypair,
  Horizon,
  Asset,
  TransactionBuilder,
  Transaction,
  Networks,
  Operation,
} = require('@stellar/stellar-sdk');
if (process.env.RUN_MONTH3_TESTNET !== '1') throw Error('Set RUN_MONTH3_TESTNET=1');
const base = process.env.TROIA_TEST_BACKEND || 'https://api.troiapay.xyz';
const dep = JSON.parse(readFileSync('deployment.testnet.json', 'utf8'));
const privatePath = '.env.month3-merchant';
const key = existsSync(privatePath)
  ? Keypair.fromSecret(readFileSync(privatePath, 'utf8').trim())
  : Keypair.random();
if (!existsSync(privatePath)) writeFileSync(privatePath, key.secret(), { mode: 0o600, flag: 'wx' });
const horizon = new Horizon.Server('https://horizon-testnet.stellar.org');
let account;
try {
  account = await horizon.loadAccount(key.publicKey());
} catch (e) {
  if (e.response?.status !== 404) throw e;
  const r = await fetch(`https://friendbot.stellar.org?addr=${key.publicKey()}`);
  if (!r.ok) throw Error('Friendbot failed');
  account = await horizon.loadAccount(key.publicKey());
}
if (!account.balances.some((b) => b.asset_code === 'USDC' && b.asset_issuer === dep.usdcIssuer)) {
  const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: new Asset('USDC', dep.usdcIssuer) }))
    .setTimeout(120)
    .build();
  tx.sign(key);
  console.log('Merchant trustline:', (await horizon.submitTransaction(tx)).hash);
}
if (process.env.TROIA_WALLET_LEDGER) {
  const p = process.env.TROIA_WALLET_LEDGER;
  if (!readFileSync(p, 'utf8').includes(key.publicKey()))
    appendFileSync(
      p,
      `\n- Troia month 3 integration merchant; TESTNET test wallet, not prize wallet; ${key.publicKey()}; private key .env.month3-merchant; ${new Date().toISOString()}.\n`,
    );
}
async function api(path, body, headers = {}) {
  const r = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const v = await r.json();
  if (!r.ok) throw Error(`${path} ${r.status} ${JSON.stringify(v)}`);
  return v;
}
const c = await api('/merchant/auth/challenge', { wallet: key.publicKey() });
const signed = new Transaction(c.xdr, Networks.TESTNET);
signed.sign(key);
const auth = await api('/merchant/auth/verify', {
  challengeId: c.challengeId,
  signedXdr: signed.toXDR(),
  name: 'Month 3 integration fixture',
  origin: 'http://localhost:5180',
});
const headers = { Authorization: `Bearer ${auth.token}` };
mkdirSync('output/month3', { recursive: true });
const mode = process.argv[2] || 'accept';
if (!['accept', 'expire', 'card', 'resume'].includes(mode))
  throw Error('accept | expire | card | resume');
const stateFile = 'output/month3/active.json';
let state;
if (mode === 'resume') state = JSON.parse(readFileSync(stateFile, 'utf8'));
else {
  const order = await api(
    '/merchant/orders',
    {
      reference: `month3-${mode}-${Date.now()}`,
      title: `Month 3 ${mode} verification`,
      amountStroops: '1000000',
      acceptanceSeconds: mode === 'expire' ? 120 : 1800,
    },
    headers,
  );
  state = {
    mode,
    order,
    merchant: key.publicKey(),
    startedAt: new Date().toISOString(),
    status: 'pending',
  };
  writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  const session = await api('/session', {});
  state.session = session.token;
  const intent = await api(
    '/intent',
    {
      orderId: order.orderId,
      destination: order.merchant,
      amountStroops: order.amountStroops,
      assetIssuer: dep.usdcIssuer,
      memoHex: deriveIds(order.orderId, order.merchant, BigInt(order.amountStroops)).memoHex,
      merchantOrderToken: new URL(order.checkoutUrl).pathname.split('/').pop(),
      paymentMethod: mode === 'card' ? 'card' : 'bank_transfer',
    },
    { 'x-troia-session': session.token },
  );
  if (mode === 'card') {
    state.paymentPageUrl = intent.paymentPageUrl;
    writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
    console.log(
      'Complete only the published iyzico SANDBOX test card form:',
      intent.paymentPageUrl,
    );
  } else {
    if (intent.bankTransfer?.providerId !== 'troia-sandbox')
      throw Error('Explicit local sandbox required');
    state.bank = intent.bankTransfer;
    writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
    await api(
      `/sandbox/bank-transfer/${order.orderId}/simulate`,
      { sandboxToken: intent.bankTransfer.sandboxToken },
      { 'x-troia-session': session.token },
    );
    console.log('Simulated bank input; order:', order.orderId);
  }
}
for (let i = 0; i < 100; i++) {
  const view = await api(
    `/merchant/checkout/${new URL(state.order.checkoutUrl).pathname.split('/').pop()}`,
  );
  if (view.status !== state.status) console.log('Status:', view.status);
  state.status = view.status;
  writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  if (state.mode !== 'expire' && view.status === 'awaiting_acceptance' && !state.acceptSubmitted) {
    const prepared = await api(`/merchant/orders/${state.order.orderId}/accept`, {}, headers);
    const tx = new Transaction(prepared.xdr, Networks.TESTNET);
    tx.sign(key);
    state.acceptSubmitted = await api(
      `/merchant/orders/${state.order.orderId}/accept`,
      { signedXdr: tx.toXDR() },
      headers,
    );
    writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  }
  if (['completed', 'expired_returned'].includes(view.status)) {
    if (view.status !== (state.mode !== 'expire' ? 'completed' : 'expired_returned'))
      throw Error('Wrong terminal state');
    const receipt = await api(`/receipt/${state.order.orderId}`);
    const proof = {
      network: 'Stellar Testnet',
      fundingLeg:
        state.mode === 'card'
          ? 'iyzico sandbox card; no real card or fiat'
          : 'Troia local simulator; fixed 50 test TRY/USDC; no real fiat and no external anchor credit claimed',
      verifiedAt: new Date().toISOString(),
      mode: state.mode,
      orderId: state.order.orderId,
      merchant: key.publicKey(),
      amountStroops: state.order.amountStroops,
      deadline: state.order.acceptanceDeadline,
      ...view,
      receipt,
    };
    delete proof.sep7;
    delete proof.checkoutUrl;
    const file = `docs/evidence/month3-${state.mode}.json`;
    writeFileSync(file, JSON.stringify(proof, null, 2) + '\n');
    console.log(
      'PASS:',
      file,
      'funding:',
      view.fundingTxHash,
      'release:',
      view.txHash,
      'return:',
      view.returnTxHash,
    );
    await api('/merchant/auth/logout', {}, headers);
    process.exit(0);
  }
  if (['failed', 'review'].includes(view.status)) throw Error(`Needs attention: ${view.status}`);
  await new Promise((r) => setTimeout(r, 3000));
}
throw Error('Timed out; inspect order, then resume (never create a replacement payment)');
