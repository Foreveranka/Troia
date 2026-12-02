import { afterEach, describe, expect, it } from 'vitest';
import { Keypair, Networks, Transaction, StrKey } from '@stellar/stellar-sdk';
import { MerchantService } from '../src/merchant-service.js';
import type { EscrowChain, EscrowRecord, MerchantOrder } from '../src/merchant-service.js';
import { OrderDb } from '../src/order-db.js';
import { LocalBankSandbox } from '../src/local-bank-sandbox.js';
import { createApp, InMemoryOrderRegistry, InMemoryStore } from '@troia/backend';
import { deriveIds } from '@troia/core';
import {
  FakeClock,
  FakePspPort,
  FakeStellarPort,
  makeConfig,
} from '../../backend/test/fakes/harness.js';
import { quote, WEBHOOK_SECRET, signV3 } from '../../backend/test/http/http-harness.js';
import type { FastifyInstance } from 'fastify';
const ESCROW = StrKey.encodeContract(Buffer.alloc(32, 7)),
  POOL = StrKey.encodeContract(Buffer.alloc(32, 8));
const KEY = Keypair.random();
const apps: FastifyInstance[] = [],
  dbs: OrderDb[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
  dbs.splice(0).forEach((d) => d.close());
});
function setup(db?: OrderDb, bankMode = false) {
  db ??= new OrderDb(':memory:');
  if (!dbs.includes(db)) dbs.push(db);
  let now = 1000;
  const records = new Map<string, EscrowRecord>(),
    funding = new Map<string, string>();
  const returned: MerchantOrder[] = [];
  const chain: EscrowChain = {
    read: async (id) => records.get(id) ?? null,
    execute: async (kind, o) => {
      if (kind === 'lock')
        records.set(o.id, {
          merchant: o.merchant,
          funding_account: POOL,
          token: 'TOKEN',
          amount: BigInt(o.amount),
          deadline: BigInt(o.deadline),
          status: ['Held'],
        });
      else records.get(o.id)!.status = ['Returned'];
      return 'a'.repeat(64);
    },
    acceptance: async () => ({ xdr: 'unsigned', hash: 'b'.repeat(64) }),
    submitAcceptance: async () => 'b'.repeat(64),
  };
  const trace: string[] = [],
    stellar = new FakeStellarPort(trace),
    psp = new FakePspPort(trace),
    clock = new FakeClock();
  const registry = new InMemoryOrderRegistry(),
    store = new InMemoryStore({ balanceStroops: 1_000_000_000n, baseSeq: 1000n });
  const bank = bankMode ? new LocalBankSandbox(db, () => now) : undefined;
  const service = new MerchantService({
    db,
    origin: 'https://troiapay.xyz',
    escrow: ESCROW,
    pool: POOL,
    issuer: 'GISSUER',
    tokenContract: 'TOKEN',
    chain,
    context: (id) => ({
      started: registry.getByOrderId(id) !== undefined,
      fundingHash: funding.get(id) ?? null,
    }),
    preflight: async () => true,
    returned: async (o) => {
      returned.push(o);
    },
    now: () => now,
  });
  const app = createApp({
    merchantCheckout: service,
    engine: {
      stellar,
      psp,
      store,
      clock,
      config: makeConfig(),
      ...(bank ? { bankTransfer: bank } : {}),
    },
    ...(bank ? { bankQuote: (amount: bigint) => bank.quote(amount) } : {}),
    registry,
    quote,
    webhookSigningSecret: WEBHOOK_SECRET,
  });
  service.register(app);
  apps.push(app);
  return {
    app,
    service,
    db,
    records,
    funding,
    returned,
    registry,
    stellar,
    bank,
    setNow: (v: number) => {
      now = v;
    },
  };
}
async function login(h: ReturnType<typeof setup>, key = KEY) {
  const c = (
    await h.app.inject({
      method: 'POST',
      url: '/merchant/auth/challenge',
      payload: { wallet: key.publicKey() },
    })
  ).json();
  const tx = new Transaction(c.xdr, Networks.TESTNET);
  tx.sign(key);
  const r = await h.app.inject({
    method: 'POST',
    url: '/merchant/auth/verify',
    payload: {
      challengeId: c.challengeId,
      signedXdr: tx.toXDR(),
      name: 'Test merchant',
      origin: 'https://merchant.example',
    },
  });
  expect(r.statusCode).toBe(200);
  return { token: r.json().token as string, challenge: c, tx };
}
async function create(h: ReturnType<typeof setup>, token: string, ref = 'ORDER-1') {
  const r = await h.app.inject({
    method: 'POST',
    url: '/merchant/orders',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      reference: ref,
      title: 'Test order',
      amountStroops: '10000000',
      acceptanceSeconds: 60,
      destination: KEY.publicKey(),
      paidPriceTry: '0.01',
    },
  });
  expect(r.statusCode).toBe(201);
  return r.json();
}
describe('merchant integration boundary', () => {
  it('funds merchant escrow only after the durable IBAN simulator observation, rejecting another capability', async () => {
    const h = setup(undefined, true),
      { token } = await login(h),
      o = await create(h, token);
    const result = await h.app.inject({
      method: 'POST',
      url: '/intent',
      payload: {
        orderId: o.orderId,
        destination: KEY.publicKey(),
        amountStroops: '10000000',
        assetIssuer: 'GISSUER',
        memoHex: deriveIds(o.orderId, KEY.publicKey(), 10_000_000n).memoHex,
        merchantOrderToken: new URL(o.checkoutUrl).pathname.split('/').pop(),
        paymentMethod: 'bank_transfer',
      },
    });
    expect(result.statusCode).toBe(200);
    const instructions = result.json().bankTransfer;
    expect(instructions.providerId).toBe('troia-sandbox');
    expect(instructions.beneficiary).toContain('DO NOT SEND');
    expect(h.stellar.submitReqs).toHaveLength(0);
    await expect(
      h.bank!.simulate({ ...instructions, sandboxToken: '0'.repeat(64) }),
    ).rejects.toThrow();
    await h.bank!.simulate(instructions);
    const restarted = new LocalBankSandbox(h.db, () => 1000);
    expect((await restarted.retrieve(instructions)).status).toBe('received');
    const r = await h.app.inject({
      method: 'POST',
      url: `/sandbox/bank-transfer/${o.orderId}/simulate`,
      payload: { sandboxToken: instructions.sandboxToken },
    });
    expect(r.statusCode).toBe(202);
    // The button records a simulation, never invents a confirmed Stellar transaction.
    expect(h.stellar.submitReqs).toHaveLength(0);
  });
  it('requires a wallet signature, rejects challenge replay, and revokes API keys', async () => {
    const h = setup(),
      auth = await login(h);
    expect(
      (
        await h.app.inject({
          method: 'POST',
          url: '/merchant/auth/verify',
          payload: { challengeId: auth.challenge.challengeId, signedXdr: auth.tx.toXDR() },
        })
      ).statusCode,
    ).toBe(401);
    expect((await h.app.inject({ method: 'GET', url: '/merchant/orders' })).statusCode).toBe(401);
    await h.app.inject({
      method: 'POST',
      url: '/merchant/auth/logout',
      headers: { authorization: `Bearer ${auth.token}` },
    });
    expect(
      (
        await h.app.inject({
          method: 'GET',
          url: '/merchant/orders',
          headers: { authorization: `Bearer ${auth.token}` },
        })
      ).statusCode,
    ).toBe(401);
  });
  it('binds the amount, recipient, issuer and deadline; API references are idempotent', async () => {
    const h = setup(),
      { token } = await login(h),
      o = await create(h, token);
    const body = {
      orderId: o.orderId,
      destination: KEY.publicKey(),
      amountStroops: '10000000',
      assetIssuer: 'GISSUER',
      memoHex: deriveIds(o.orderId, KEY.publicKey(), 10_000_000n).memoHex,
      merchantOrderToken: new URL(o.checkoutUrl).pathname.split('/').pop(),
    };
    expect(h.service.authorize({ ...body, amountStroops: '1' })).toMatchObject({
      error: 'MerchantOrderMismatch',
    });
    expect(h.service.authorize({ ...body, destination: ESCROW })).toMatchObject({
      error: 'MerchantOrderMismatch',
    });
    const { merchantOrderToken: _cap, ...stripped } = body;
    expect(h.service.authorize(stripped)).toMatchObject({ error: 'MerchantCapabilityRequired' });
    expect(h.service.authorize({ destination: ESCROW })).toMatchObject({
      error: 'MerchantCapabilityRequired',
    });
    expect(h.service.authorize(body)).toMatchObject({
      managed: true,
      body: { destination: ESCROW, amountStroops: '10000000' },
    });
    const replay = await h.app.inject({
      method: 'POST',
      url: '/merchant/orders',
      headers: { authorization: `Bearer ${token}` },
      payload: { reference: 'ORDER-1', amountStroops: '10000000' },
    });
    expect(replay.json().orderId).toBe(o.orderId);
    h.setNow(1060);
    expect(h.service.authorize(body)).toMatchObject({ error: 'OrderExpired' });
  });
  it('runs existing verified card engine into escrow and reports awaiting acceptance rather than completed', async () => {
    const h = setup(),
      { token } = await login(h),
      o = await create(h, token),
      id = o.orderId;
    const body = {
      orderId: id,
      destination: KEY.publicKey(),
      amountStroops: '10000000',
      assetIssuer: 'GISSUER',
      memoHex: deriveIds(id, KEY.publicKey(), 10_000_000n).memoHex,
      merchantOrderToken: new URL(o.checkoutUrl).pathname.split('/').pop(),
    };
    expect((await h.app.inject({ method: 'POST', url: '/intent', payload: body })).statusCode).toBe(
      200,
    );
    const rec = h.registry.getByOrderId(id)!;
    expect(rec.ctx.destination).toBe(ESCROW);
    const event = {
      iyziEventType: 'CHECKOUT_FORM_AUTH',
      iyziPaymentId: 'iyzi-pay-1',
      token: rec.ctx.token!,
      paymentConversationId: rec.ctx.conversationId,
      status: 'SUCCESS',
    };
    await h.app.inject({
      method: 'POST',
      url: '/webhook',
      headers: { 'x-iyz-signature-v3': signV3(WEBHOOK_SECRET, event) },
      payload: event,
    });
    expect(h.stellar.submitReqs[0]?.merchant).toBe(ESCROW);
    h.funding.set(id, 'f'.repeat(64));
    await h.service.tick();
    await h.service.tick();
    expect((await h.app.inject(`/status/${id}`)).json().status).toBe('awaiting_acceptance');
    expect((await h.app.inject(`/receipt/${id}`)).json().txHash).toBeNull();
  });
  it('persists orders across restarts, blocks other merchants, and exposes the return/fiat-refund distinction', async () => {
    const h = setup(),
      { token } = await login(h),
      o = await create(h, token);
    const other = await login(h, Keypair.random());
    expect(
      (
        await h.app.inject({
          method: 'POST',
          url: `/merchant/orders/${o.orderId}/accept`,
          headers: { authorization: `Bearer ${other.token}` },
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
    h.funding.set(o.orderId, 'f'.repeat(64));
    await h.service.tick();
    await h.service.tick();
    h.setNow(1060);
    await h.service.tick();
    await h.service.tick();
    expect(h.service.view(o.orderId)).toMatchObject({
      status: 'expired_returned',
      fiatRefundStatus: 'manual_review_required',
      fundingAccount: POOL,
    });
    const restarted = setup(h.db);
    expect(restarted.service.get(o.orderId)?.state).toBe('expired_returned');
    expect(h.returned.length).toBeGreaterThan(0);
  });
});
