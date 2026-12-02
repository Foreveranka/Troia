// Narrow interoperability fixture: never production, never a new general-purpose payout rail.
import { createRequire } from 'node:module';
const require = createRequire(new URL('../packages/composition/package.json', import.meta.url));
const {
  StrKey,
  TransactionBuilder,
  Memo,
  Operation,
  Asset,
  Networks,
  Transaction,
} = require('@stellar/stellar-sdk');
export const HARELINK_ORIGIN = 'https://stellar-paylink-lac.vercel.app';
export function linkSlug(value) {
  const u = new URL(value);
  if (
    u.origin !== HARELINK_ORIGIN ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !/^\/pay\/[A-Za-z0-9]{12}$/.test(u.pathname)
  )
    throw Error('Use the exact public HareLink payment URL');
  return u.pathname.split('/').pop();
}
export function validateLink(link, slug, issuer, now = Date.now()) {
  if (
    !link ||
    link.slug !== slug ||
    link.status !== 'pending' ||
    !StrKey.isValidEd25519PublicKey(link.destination) ||
    link.asset?.type !== 'credit_alphanum' ||
    link.asset.code !== 'USDC' ||
    link.asset.issuer !== issuer ||
    typeof link.memo !== 'string' ||
    !/^PL[A-Z0-9]{1,26}$/.test(link.memo) ||
    typeof link.amount !== 'string' ||
    !/^(0|[1-9]\d*)(\.\d{1,7})?$/.test(link.amount)
  )
    throw Error('Unsupported or changed HareLink request');
  const [w, f = ''] = link.amount.split('.');
  const amount = BigInt(w) * 10_000_000n + BigInt(f.padEnd(7, '0'));
  if (amount <= 0n || amount > 1_000_000n) throw Error('This test is capped at 0.1 test USDC');
  if (
    !Number.isFinite(Date.parse(link.createdAt)) ||
    Date.parse(link.createdAt) > now ||
    (link.expiresAt !== null &&
      (!Number.isFinite(Date.parse(link.expiresAt)) || Date.parse(link.expiresAt) <= now))
  )
    throw Error('Invalid payment window');
  return {
    slug,
    destination: link.destination,
    issuer,
    amountStroops: amount.toString(),
    amount: `${amount / 10_000_000n}.${(amount % 10_000_000n).toString().padStart(7, '0')}`,
    memo: link.memo,
    createdAt: link.createdAt,
    expiresAt: link.expiresAt,
  };
}
export function buildRelayPayment(account, key, expected) {
  if (account.accountId() !== key.publicKey() || key.publicKey() === expected.destination)
    throw Error('Separate relay required');
  const tx = new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    memo: Memo.text(expected.memo),
  })
    .addOperation(
      Operation.payment({
        destination: expected.destination,
        asset: new Asset('USDC', expected.issuer),
        amount: expected.amount,
      }),
    )
    .setTimeout(120)
    .build();
  tx.sign(key);
  return {
    xdr: tx.toXDR(),
    hash: Buffer.from(tx.hash()).toString('hex'),
    sequence: tx.sequence,
    maxTime: Number(tx.timeBounds.maxTime),
  };
}
export function validateRelayEnvelope(saved, key, expected) {
  const tx = new Transaction(saved.xdr, Networks.TESTNET),
    op = tx.operations[0];
  if (
    Buffer.from(tx.hash()).toString('hex') !== saved.hash ||
    tx.source !== key.publicKey() ||
    tx.sequence !== saved.sequence ||
    Number(tx.timeBounds?.maxTime) !== saved.maxTime ||
    tx.memo.type !== 'text' ||
    (typeof tx.memo.value === 'string'
      ? tx.memo.value
      : Buffer.from(tx.memo.value).toString('utf8')) !== expected.memo ||
    tx.operations.length !== 1 ||
    op?.type !== 'payment' ||
    op.destination !== expected.destination ||
    op.asset.code !== 'USDC' ||
    op.asset.issuer !== expected.issuer ||
    op.amount !== expected.amount ||
    !tx.signatures.some((s) => key.verify(tx.hash(), s.signature))
  )
    throw Error('Persisted classic payment does not match the HareLink request');
  return tx;
}
