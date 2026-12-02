import { createHash, randomBytes } from 'node:crypto';
import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { MerchantCheckout } from '@troia/backend';
import { deriveIds } from '@troia/core';
import { OrderDb } from './order-db.js';

export interface MerchantOrder {
  id: string;
  merchant: string;
  reference: string;
  title: string;
  amount: string;
  deadline: number;
  token: string;
  state: 'pending' | 'payment_received' | 'awaiting_acceptance' | 'completed' | 'expired_returned';
  fundingHash: string | null;
  lockHash: string | null;
  releaseHash: string | null;
  returnHash: string | null;
}
export interface EscrowRecord {
  merchant: string;
  funding_account: string;
  token: string;
  amount: bigint;
  deadline: bigint;
  status: string[];
  lockHash?: string;
  releaseHash?: string;
  returnHash?: string;
}
export interface EscrowChain {
  read(id: string): Promise<EscrowRecord | null>;
  execute(kind: 'lock' | 'expire', order: MerchantOrder): Promise<string | null>;
  acceptance(order: MerchantOrder): Promise<{ xdr: string; hash: string }>;
  submitAcceptance(order: MerchantOrder, signedXdr: string): Promise<string>;
}
export interface MerchantOptions {
  db: OrderDb;
  origin: string;
  escrow: string;
  pool: string;
  issuer: string;
  tokenContract: string;
  chain: EscrowChain;
  context(id: string): { started: boolean; fundingHash: string | null; status?: string };
  preflight(wallet: string): Promise<boolean>;
  returned(order: MerchantOrder): Promise<void>;
  now?: () => number;
}
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const nonce = () => randomBytes(32).toString('hex');
const MAX_AMOUNT = 5_000_000_000n;

export class MerchantService implements MerchantCheckout {
  private readonly now: () => number;
  constructor(readonly options: MerchantOptions) {
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
    options.db.run(
      `CREATE TABLE IF NOT EXISTS merchant_profiles (wallet TEXT PRIMARY KEY, name TEXT NOT NULL, origin TEXT NOT NULL)`,
    );
    options.db.run(
      `CREATE TABLE IF NOT EXISTS merchant_challenges (id TEXT PRIMARY KEY, wallet TEXT NOT NULL, hash TEXT NOT NULL, expires INTEGER NOT NULL)`,
    );
    options.db.run(
      `CREATE TABLE IF NOT EXISTS merchant_keys (hash TEXT PRIMARY KEY, wallet TEXT NOT NULL, expires INTEGER NOT NULL)`,
    );
    options.db.run(
      `CREATE TABLE IF NOT EXISTS merchant_orders (id TEXT PRIMARY KEY, merchant TEXT NOT NULL, reference TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(merchant, reference))`,
    );
    options.db.run(
      `CREATE TABLE IF NOT EXISTS escrow_actions (id TEXT PRIMARY KEY, data TEXT NOT NULL)`,
    );
  }
  private save(o: MerchantOrder) {
    this.options.db.run(
      'INSERT INTO merchant_orders(id, merchant, reference, data) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
      o.id,
      o.merchant,
      o.reference,
      JSON.stringify(o),
    );
  }
  get(id: string): MerchantOrder | undefined {
    const row = this.options.db.get('SELECT data FROM merchant_orders WHERE id=?', id);
    return row ? (JSON.parse(row.data as string) as MerchantOrder) : undefined;
  }
  all(wallet?: string): MerchantOrder[] {
    return this.options.db
      .all(
        `SELECT data FROM merchant_orders${wallet ? ' WHERE merchant=?' : ''}`,
        ...(wallet ? [wallet] : []),
      )
      .map((r) => JSON.parse(r.data as string) as MerchantOrder);
  }
  private wallet(req: FastifyRequest): string | undefined {
    const key = req.headers.authorization?.replace(/^Bearer /, '');
    if (!key || key.length > 200) return undefined;
    const row = this.options.db.get(
      'SELECT wallet,expires FROM merchant_keys WHERE hash=?',
      digest(key),
    );
    return row && Number(row.expires) > this.now() ? (row.wallet as string) : undefined;
  }
  private checkout(o: MerchantOrder) {
    const amount = `${BigInt(o.amount) / 10_000_000n}.${(BigInt(o.amount) % 10_000_000n).toString().padStart(7, '0')}`;
    const p = new URLSearchParams({
      destination: o.merchant,
      amount,
      asset_code: 'USDC',
      asset_issuer: this.options.issuer,
      memo: o.id,
      memo_type: 'MEMO_TEXT',
      troia_order: o.token,
    });
    return {
      orderId: o.id,
      merchant: o.merchant,
      title: o.title,
      amountStroops: o.amount,
      amountUsdc: amount,
      assetIssuer: this.options.issuer,
      acceptanceDeadline: o.deadline,
      status: o.state,
      checkoutUrl: `${this.options.origin}/checkout/${o.token}`,
      sep7: `web+stellar:pay?${p}`,
    };
  }
  authorize(body: Record<string, unknown>) {
    const cap = body.merchantOrderToken;
    if (cap === undefined)
      return body.destination === this.options.escrow ||
        (typeof body.orderId === 'string' && this.get(body.orderId) !== undefined)
        ? { error: 'MerchantCapabilityRequired', status: 403 }
        : { body, managed: false };
    if (typeof cap !== 'string' || cap.length !== 64)
      return { error: 'InvalidMerchantOrder', status: 403 };
    const o = this.all().find((x) => x.token === cap);
    if (
      !o ||
      body.orderId !== o.id ||
      body.destination !== o.merchant ||
      body.amountStroops !== o.amount ||
      body.assetIssuer !== this.options.issuer ||
      body.memoHex !== deriveIds(o.id, o.merchant, BigInt(o.amount)).memoHex
    )
      return { error: 'MerchantOrderMismatch', status: 403 };
    if (o.state !== 'pending' && !this.options.context(o.id).started)
      return { error: 'OrderClosed', status: 409 };
    if (this.now() >= o.deadline && !this.options.context(o.id).started)
      return { error: 'OrderExpired', status: 409 };
    return { body: { ...body, destination: this.options.escrow }, managed: true };
  }
  view(id: string): Record<string, unknown> | undefined {
    const o = this.get(id);
    if (!o) return undefined;
    const ctx = this.options.context(id);
    const state =
      o.state === 'pending' && ctx.fundingHash
        ? 'payment_received'
        : o.state === 'pending' && !ctx.started && this.now() >= o.deadline
          ? 'failed'
          : o.state;
    return {
      status:
        ctx.status === 'review' || ctx.status === 'failed'
          ? ctx.status
          : state === 'pending'
            ? (ctx.status ?? 'pending')
            : state,
      merchant: o.merchant,
      acceptanceDeadline: o.deadline,
      escrowContract: this.options.escrow,
      fundingAccount: this.options.pool,
      fundingTxHash: o.fundingHash ?? ctx.fundingHash,
      txHash: o.releaseHash,
      lockTxHash: o.lockHash,
      returnTxHash: o.returnHash,
      fiatRefundStatus: state === 'expired_returned' ? 'manual_review_required' : 'not_requested',
    };
  }
  register(app: FastifyInstance) {
    const limit = { config: { rateLimit: { max: 20, timeWindow: 60_000 } } };
    app.post('/merchant/auth/challenge', limit, async (req, reply) => {
      const b = req.body as { wallet?: string };
      if (!b?.wallet || !StrKey.isValidEd25519PublicKey(b.wallet))
        return reply.code(400).send({ error: 'InvalidWallet' });
      const id = nonce(),
        expires = this.now() + 300;
      const tx = new TransactionBuilder(new Account(b.wallet, '-1'), {
        fee: '100',
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(
          Operation.manageData({
            name: new URL(this.options.origin).host,
            value: Buffer.from(id, 'hex'),
          }),
        )
        .setTimebounds(this.now() - 10, expires)
        .build();
      this.options.db.run('DELETE FROM merchant_challenges WHERE expires<=?', this.now());
      this.options.db.run(
        'INSERT INTO merchant_challenges VALUES(?,?,?,?)',
        id,
        b.wallet,
        Buffer.from(tx.hash()).toString('hex'),
        expires,
      );
      return {
        challengeId: id,
        xdr: tx.toXDR(),
        networkPassphrase: Networks.TESTNET,
        expiresAtUnix: expires,
      };
    });
    app.post('/merchant/auth/verify', limit, async (req, reply) => {
      const b = req.body as {
        challengeId?: string;
        signedXdr?: string;
        name?: string;
        origin?: string;
      };
      const c =
        typeof b?.challengeId === 'string'
          ? this.options.db.get('SELECT * FROM merchant_challenges WHERE id=?', b.challengeId)
          : undefined;
      if (!c || Number(c.expires) <= this.now())
        return reply.code(401).send({ error: 'ChallengeExpired' });
      try {
        const tx = new Transaction(b.signedXdr!, Networks.TESTNET);
        const key = Keypair.fromPublicKey(c.wallet as string);
        if (
          Buffer.from(tx.hash()).toString('hex') !== c.hash ||
          !tx.signatures.some((s) => key.verify(tx.hash(), s.signature))
        )
          throw Error('signature');
        const origin = new URL(b.origin ?? this.options.origin).origin;
        if (
          !origin.startsWith('https://') &&
          !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
        )
          throw Error('origin');
        const name = typeof b.name === 'string' ? b.name.trim().slice(0, 80) : 'Merchant';
        const token = nonce();
        this.options.db.transaction(() => {
          if (!this.options.db.run('DELETE FROM merchant_challenges WHERE id=?', b.challengeId!))
            throw Error('used');
          this.options.db.run(
            'INSERT INTO merchant_profiles VALUES(?,?,?) ON CONFLICT(wallet) DO UPDATE SET name=excluded.name,origin=excluded.origin',
            c.wallet as string,
            name,
            origin,
          );
          this.options.db.run(
            'INSERT INTO merchant_keys VALUES(?,?,?)',
            digest(token),
            c.wallet as string,
            this.now() + 30 * 86400,
          );
        });
        return { token, wallet: c.wallet, expiresAtUnix: this.now() + 30 * 86400 };
      } catch {
        return reply.code(401).send({ error: 'InvalidWalletSignature' });
      }
    });
    app.post('/merchant/auth/logout', async (req, reply) => {
      const key = req.headers.authorization?.replace(/^Bearer /, '');
      if (!key) return reply.code(401).send({ error: 'Unauthorized' });
      this.options.db.run('DELETE FROM merchant_keys WHERE hash=?', digest(key));
      return { ok: true };
    });
    app.post('/merchant/orders', limit, async (req, reply) => {
      const wallet = this.wallet(req);
      if (!wallet) return reply.code(401).send({ error: 'Unauthorized' });
      const b = req.body as {
        reference?: string;
        title?: string;
        amountStroops?: string;
        acceptanceSeconds?: number;
      };
      if (
        !b ||
        typeof b.reference !== 'string' ||
        !/^[\w.-]{1,100}$/.test(b.reference) ||
        typeof b.amountStroops !== 'string' ||
        !/^[1-9][0-9]{0,10}$/.test(b.amountStroops) ||
        BigInt(b.amountStroops) > MAX_AMOUNT
      )
        return reply.code(400).send({ error: 'InvalidOrder' });
      const seconds = b.acceptanceSeconds ?? 3600;
      if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 86400)
        return reply.code(400).send({ error: 'InvalidDeadline' });
      const existing = this.all(wallet).find((o) => o.reference === b.reference);
      if (existing)
        return existing.amount === b.amountStroops
          ? this.checkout(existing)
          : reply.code(409).send({ error: 'ReferenceConflict' });
      if (!(await this.options.preflight(wallet)))
        return reply.code(422).send({ error: 'MerchantCannotReceiveUSDC' });
      const o: MerchantOrder = {
        id: `m3-${randomBytes(12).toString('hex')}`,
        merchant: wallet,
        reference: b.reference,
        title: typeof b.title === 'string' ? b.title.slice(0, 120) : 'Order',
        amount: b.amountStroops,
        deadline: this.now() + seconds,
        token: nonce(),
        state: 'pending',
        fundingHash: null,
        lockHash: null,
        releaseHash: null,
        returnHash: null,
      };
      this.save(o);
      return reply.code(201).send(this.checkout(o));
    });
    app.get('/merchant/orders', async (req, reply) => {
      const wallet = this.wallet(req);
      if (!wallet) return reply.code(401).send({ error: 'Unauthorized' });
      return {
        orders: this.all(wallet).map((o) => ({
          ...this.checkout(o),
          ...this.view(o.id),
          reference: o.reference,
        })),
      };
    });
    app.get<{ Params: { token: string } }>('/merchant/checkout/:token', async (req, reply) => {
      const o = this.all().find((x) => x.token === req.params.token);
      return o
        ? { ...this.checkout(o), ...this.view(o.id) }
        : reply.code(404).send({ error: 'NotFound' });
    });
    app.post<{ Params: { id: string } }>(
      '/merchant/orders/:id/accept',
      limit,
      async (req, reply) => {
        const wallet = this.wallet(req),
          o = this.get(req.params.id);
        if (!wallet) return reply.code(401).send({ error: 'Unauthorized' });
        if (!o || o.merchant !== wallet) return reply.code(404).send({ error: 'NotFound' });
        if (o.state !== 'awaiting_acceptance' || this.now() >= o.deadline)
          return reply.code(409).send({ error: 'OrderNotAcceptable' });
        const signed = (req.body as { signedXdr?: string } | null)?.signedXdr;
        if (signed) {
          try {
            return { txHash: await this.options.chain.submitAcceptance(o, signed) };
          } catch {
            return reply.code(409).send({ error: 'AcceptanceUnconfirmed' });
          }
        }
        return this.options.chain.acceptance(o);
      },
    );
  }
  async tick() {
    for (const o of this.all()) {
      if (o.state === 'completed' || o.state === 'expired_returned') continue;
      const ctx = this.options.context(o.id);
      if (!ctx.fundingHash) continue;
      o.fundingHash = ctx.fundingHash;
      const record = await this.options.chain.read(o.id);
      if (record) {
        o.lockHash = record.lockHash ?? o.lockHash;
        o.releaseHash = record.releaseHash ?? o.releaseHash;
        o.returnHash = record.returnHash ?? o.returnHash;
        if (
          record.merchant !== o.merchant ||
          record.funding_account !== this.options.pool ||
          record.token !== this.options.tokenContract ||
          record.amount !== BigInt(o.amount) ||
          record.deadline !== BigInt(o.deadline)
        )
          throw Error(`Escrow record mismatch: ${o.id}`);
        const status = record.status[0];
        if (status === 'Released') {
          o.state = 'completed';
          this.save(o);
          continue;
        }
        if (status === 'Returned') {
          o.state = 'expired_returned';
          await this.options.returned(o);
          this.save(o);
          continue;
        }
        o.state = 'awaiting_acceptance';
        this.save(o);
        if (this.now() >= o.deadline) {
          const hash = await this.options.chain.execute('expire', o);
          if (hash) {
            o.returnHash = hash;
            this.save(o);
          }
        }
      } else {
        o.state = 'payment_received';
        this.save(o);
        const hash = await this.options.chain.execute('lock', o);
        if (hash) {
          o.lockHash = hash;
          this.save(o);
        }
      }
    }
  }
}

type Action = {
  hash: string;
  xdr: string;
  maxTime: number;
  seq: string;
  done?: boolean;
  review?: boolean;
};
/** Dedicated keeper account: never shares the payout operator's sequence. Exact bytes are durable before send. */
export class SorobanEscrowChain implements EscrowChain {
  private readonly signer: Keypair;
  private readonly server: rpc.Server;
  constructor(
    private readonly db: OrderDb,
    private readonly contract: string,
    secret: string,
    rpcUrl: string,
  ) {
    this.signer = Keypair.fromSecret(secret);
    this.server = new rpc.Server(rpcUrl);
  }
  private key(order: MerchantOrder) {
    return deriveIds(order.id, this.contract, BigInt(order.amount)).txId;
  }
  private async build(source: string, fn: string, args: xdr.ScVal[]) {
    const account = await this.server.getAccount(source);
    const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(new Contract(this.contract).call(fn, ...args))
      .setTimeout(45)
      .build();
    return this.server.prepareTransaction(tx);
  }
  async read(id: string): Promise<EscrowRecord | null> {
    // tx_id is derived from the engine's actual funding destination (this escrow).
    const row = this.db.get('SELECT data FROM merchant_orders WHERE id=?', id);
    if (!row) return null;
    const o = JSON.parse(row.data as string) as MerchantOrder;
    const tx = new TransactionBuilder(new Account(this.signer.publicKey(), '0'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        new Contract(this.contract).call('order', nativeToScVal(Buffer.from(this.key(o)))),
      )
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim)) throw Error('Escrow read unavailable');
    const record = sim.result ? (scValToNative(sim.result.retval) as EscrowRecord | null) : null;
    if (record) {
      for (const [kind, field] of [
        ['lock', 'lockHash'],
        ['accept', 'releaseHash'],
        ['expire', 'returnHash'],
      ] as const) {
        const action = this.action(`${kind}:${id}`);
        if (
          action &&
          (action.done || (await this.server.getTransaction(action.hash)).status === 'SUCCESS')
        ) {
          this.save(`${kind}:${id}`, { ...action, done: true });
          record[field] = action.hash;
        }
      }
    }
    return record;
  }
  private action(id: string): Action | undefined {
    const r = this.db.get('SELECT data FROM escrow_actions WHERE id=?', id);
    return r ? (JSON.parse(r.data as string) as Action) : undefined;
  }
  private save(id: string, a: Action) {
    this.db.run(
      'INSERT INTO escrow_actions VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
      id,
      JSON.stringify(a),
    );
  }
  private async drive(id: string, a: Action): Promise<string | null> {
    if (a.done) return a.hash;
    if (a.review) throw Error(`Escrow action needs review: ${id}`);
    const r = await this.server.getTransaction(a.hash);
    if (r.status === 'SUCCESS') {
      this.save(id, { ...a, done: true });
      return a.hash;
    }
    if (r.status === 'FAILED') {
      this.db.run('DELETE FROM escrow_actions WHERE id=?', id);
      return null;
    }
    // Resolve expiry against the ledger's timestamp, not the machine's wall clock.
    if (BigInt(r.latestLedgerCloseTime) > BigInt(a.maxTime)) {
      const account = await this.server.getAccount(new Transaction(a.xdr, Networks.TESTNET).source);
      if (BigInt(account.sequenceNumber()) >= BigInt(a.seq)) {
        this.save(id, { ...a, review: true });
        throw Error(`Unknown escrow outcome: ${id}`);
      }
      this.db.run('DELETE FROM escrow_actions WHERE id=?', id);
      return null;
    }
    await this.server.sendTransaction(new Transaction(a.xdr, Networks.TESTNET));
    return null;
  }
  async execute(kind: 'lock' | 'expire', o: MerchantOrder) {
    const id = `${kind}:${o.id}`;
    const existing = this.action(id);
    if (existing) return this.drive(id, existing);
    // One outstanding keeper envelope at a time, also across process restarts.
    for (const row of this.db.all('SELECT id,data FROM escrow_actions')) {
      const a = JSON.parse(row.data as string) as Action;
      if (!a.done && !(row.id as string).startsWith('accept:')) {
        await this.drive(row.id as string, a);
        return null;
      }
    }
    const args = [nativeToScVal(Buffer.from(this.key(o)))];
    if (kind === 'lock')
      args.push(
        new Address(o.merchant).toScVal(),
        nativeToScVal(BigInt(o.amount), { type: 'i128' }),
        nativeToScVal(BigInt(o.deadline), { type: 'u64' }),
      );
    const tx = await this.build(this.signer.publicKey(), kind, args);
    tx.sign(this.signer);
    const a: Action = {
      hash: Buffer.from(tx.hash()).toString('hex'),
      xdr: tx.toXDR(),
      maxTime: Number(tx.timeBounds!.maxTime),
      seq: tx.sequence,
    };
    this.save(id, a);
    return this.drive(id, a);
  }
  async acceptance(o: MerchantOrder) {
    const id = `accept:${o.id}`,
      old = this.action(id);
    if (old && Number(old.maxTime) > Math.floor(Date.now() / 1000))
      return { xdr: old.xdr, hash: old.hash };
    const tx = await this.build(o.merchant, 'accept', [nativeToScVal(Buffer.from(this.key(o)))]);
    this.save(id, {
      hash: Buffer.from(tx.hash()).toString('hex'),
      xdr: tx.toXDR(),
      maxTime: Number(tx.timeBounds!.maxTime),
      seq: tx.sequence,
    });
    return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString('hex') };
  }
  async submitAcceptance(o: MerchantOrder, signedXdr: string) {
    const id = `accept:${o.id}`,
      expected = this.action(id);
    if (!expected) throw Error('No prepared acceptance');
    const tx = new Transaction(signedXdr, Networks.TESTNET);
    if (Buffer.from(tx.hash()).toString('hex') !== expected.hash || tx.source !== o.merchant)
      throw Error('Acceptance mismatch');
    if (
      !tx.signatures.some((s) => Keypair.fromPublicKey(o.merchant).verify(tx.hash(), s.signature))
    )
      throw Error('Missing merchant signature');
    this.save(id, { ...expected, xdr: signedXdr });
    await this.server.sendTransaction(tx);
    return expected.hash;
  }
}
