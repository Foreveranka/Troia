// Read-only verification independent of backend status claims.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { deriveIds } from '../packages/core/dist/index.js';
import { format } from 'prettier';
const require = createRequire(new URL('../packages/composition/package.json', import.meta.url));
const {
  rpc,
  Account,
  TransactionBuilder,
  Networks,
  Contract,
  Address,
  nativeToScVal,
  scValToNative,
} = require('@stellar/stellar-sdk');
const dep = JSON.parse(readFileSync('deployment.testnet.json', 'utf8')),
  server = new rpc.Server('https://soroban-testnet.stellar.org');
async function read(contract, fn, args = []) {
  const tx = new TransactionBuilder(new Account(dep.keeperPublic, '0'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(new Contract(contract).call(fn, ...args))
    .setTimeout(30)
    .build();
  const r = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(r) || !r.result) throw Error('Chain read unavailable');
  return scValToNative(r.result.retval);
}
const result = { network: 'Stellar Testnet', verifiedAt: new Date().toISOString(), orders: [] };
for (const mode of ['accept', 'expire', 'card']) {
  const proof = JSON.parse(readFileSync(`docs/evidence/month3-${mode}.json`, 'utf8'));
  const id = deriveIds(proof.orderId, dep.escrowContract, BigInt(proof.amountStroops)).txId;
  const order = await read(dep.escrowContract, 'order', [nativeToScVal(Buffer.from(id))]);
  const funding = await read(dep.troyPool, 'payment', [nativeToScVal(Buffer.from(id))]);
  if (
    order.merchant !== proof.merchant ||
    order.funding_account !== dep.troyPool ||
    order.token !== dep.usdcSacContractId ||
    order.amount !== BigInt(proof.amountStroops) ||
    order.status[0] !== (mode !== 'expire' ? 'Released' : 'Returned')
  )
    throw Error('Escrow order mismatch');
  if (
    funding.destination !== dep.escrowContract ||
    funding.token !== dep.usdcSacContractId ||
    funding.amount !== BigInt(proof.amountStroops)
  )
    throw Error('Funding proof mismatch');
  for (const hash of [
    proof.fundingTxHash,
    proof.lockTxHash,
    proof.txHash,
    proof.returnTxHash,
  ].filter(Boolean))
    if ((await server.getTransaction(hash)).status !== 'SUCCESS')
      throw Error('Transaction not confirmed');
  result.orders.push({ mode, orderId: proof.orderId, record: order, fundingProof: funding });
}
result.locked = await read(dep.escrowContract, 'locked');
result.escrowBalance = await read(dep.usdcSacContractId, 'balance', [
  new Address(dep.escrowContract).toScVal(),
]);
if (result.locked !== 0n || result.escrowBalance !== 0n)
  throw Error('Escrow has unresolved held funds');
result.poolBalance = await read(dep.troyPool, 'balance');
writeFileSync(
  'docs/evidence/month3-chain-verification.json',
  await format(
    JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2),
    { parser: 'json' },
  ),
);
console.log('PASS: independent chain proof, confirmed transactions, escrow fully resolved');
