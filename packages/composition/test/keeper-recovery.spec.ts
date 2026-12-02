import { afterEach, expect, it, vi } from 'vitest';
import { Account, Keypair, Networks, StrKey, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { OrderDb } from '../src/order-db.js';
import { SorobanEscrowChain, type MerchantOrder } from '../src/merchant-service.js';
const keeper = Keypair.random(),
  contract = StrKey.encodeContract(Buffer.alloc(32, 9));
const dbs: OrderDb[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  dbs.splice(0).forEach((d) => d.close());
});
function setup(done = false) {
  const db = new OrderDb(':memory:');
  dbs.push(db);
  db.run('CREATE TABLE escrow_actions(id TEXT PRIMARY KEY,data TEXT NOT NULL)');
  const chain = new SorobanEscrowChain(
    db,
    contract,
    keeper.secret(),
    'https://soroban-testnet.stellar.org',
  );
  const tx = new TransactionBuilder(new Account(keeper.publicKey(), '99'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .setTimebounds(1, 2000)
    .build();
  tx.sign(keeper);
  const action = {
    hash: Buffer.from(tx.hash()).toString('hex'),
    xdr: tx.toXDR(),
    seq: tx.sequence,
    maxTime: 2000,
    done,
  };
  db.run('INSERT INTO escrow_actions VALUES(?,?)', 'lock:order-1', JSON.stringify(action));
  const order = { id: 'order-1' } as MerchantOrder;
  return { db, chain, action, order };
}
it('resends the exact durable envelope across a restart while its outcome is unknown', async () => {
  const h = setup();
  vi.spyOn(rpc.Server.prototype, 'getTransaction').mockResolvedValue({
    status: 'NOT_FOUND',
    latestLedgerCloseTime: '1999',
  } as never);
  const send = vi
    .spyOn(rpc.Server.prototype, 'sendTransaction')
    .mockResolvedValue({ status: 'PENDING' } as never);
  expect(await h.chain.execute('lock', h.order)).toBeNull();
  expect(send.mock.calls[0]![0].toXDR()).toBe(h.action.xdr);
  expect(
    JSON.parse(
      h.db.get('SELECT data FROM escrow_actions WHERE id=?', 'lock:order-1')!.data as string,
    ).hash,
  ).toBe(h.action.hash);
});
it('quarantines an expired envelope with a burned unobservable sequence instead of replacing it', async () => {
  const h = setup();
  vi.spyOn(rpc.Server.prototype, 'getTransaction').mockResolvedValue({
    status: 'NOT_FOUND',
    latestLedgerCloseTime: '2001',
  } as never);
  vi.spyOn(rpc.Server.prototype, 'getAccount').mockResolvedValue(
    new Account(keeper.publicKey(), '100'),
  );
  const send = vi.spyOn(rpc.Server.prototype, 'sendTransaction');
  await expect(h.chain.execute('lock', h.order)).rejects.toThrow('Unknown escrow outcome');
  await expect(h.chain.execute('lock', h.order)).rejects.toThrow('needs review');
  expect(send).not.toHaveBeenCalled();
});
it('retains completed action evidence after RPC transaction history expires', async () => {
  const h = setup(true),
    read = vi.spyOn(rpc.Server.prototype, 'getTransaction');
  expect(await h.chain.execute('lock', h.order)).toBe(h.action.hash);
  expect(read).not.toHaveBeenCalled();
});
