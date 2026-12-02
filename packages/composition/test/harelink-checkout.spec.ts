import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { Keypair } from '@stellar/stellar-sdk';
import { deriveIds } from '@troia/core';
import { mintSessionToken } from '@troia/backend';
import { OrderDb } from '../src/order-db.js';
import { HareLinkCheckout } from '../src/harelink-checkout.js';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'troia-hare-'));
  dirs.push(dir);
  const slug = 'aBCd12345678',
    id = `hare-${slug}`,
    wallet = Keypair.random().publicKey(),
    relay = Keypair.random().publicKey(),
    issuer = Keypair.random().publicKey();
  const state = {
    orderId: id,
    relay,
    verified: false,
    expected: {
      destination: wallet,
      issuer,
      amount: '0.1000000',
      amountStroops: '1000000',
      memo: 'PLTEST',
      expiresAt: null,
    },
  };
  const path = join(dir, `${slug}.json`);
  writeFileSync(path, JSON.stringify(state));
  const ctx: { status?: string; fundingHash: string | null; paidPriceTry: string | null } = {
    fundingHash: null,
    paidPriceTry: null,
  };
  const run = vi.fn(async (_slug: string, prepare: boolean) => {
    if (!prepare) {
      const s = JSON.parse(readFileSync(path, 'utf8'));
      s.verified = true;
      s.classic = { hash: 'final-harelink-hash' };
      writeFileSync(path, JSON.stringify(s));
    }
  });
  const options = {
    db: new OrderDb(join(dir, 'bindings.db')),
    stateDir: dir,
    secretPath: join(dir, 'secret'),
    script: 'test.mjs',
    cwd: dir,
    deploymentPath: 'deployment.json',
    sessionSecret: 'test-session',
    context: () => ctx,
    run,
  };
  const service = new HareLinkCheckout(options);
  return { dir, slug, id, wallet, relay, issuer, state, path, ctx, run, options, service };
}
it('binds the exact third-party payee and amount; rejects client retargeting and missing capabilities', async () => {
  const f = fixture(),
    prepared = await f.service.prepare(f.slug),
    p = new URLSearchParams(prepared.sep7.split('?')[1]);
  const body = {
    orderId: f.id,
    destination: f.wallet,
    amountStroops: '1000000',
    assetIssuer: f.issuer,
    memoHex: deriveIds(f.id, f.wallet, 1000000n).memoHex,
    hareLinkSlug: f.slug,
    hareLinkToken: p.get('troia_harelink_token'),
  };
  expect(f.service.authorize(body)).toMatchObject({
    managed: true,
    body: { destination: f.relay },
  });
  for (const changed of [
    { destination: Keypair.random().publicKey() },
    { amountStroops: '2000000' },
    { hareLinkToken: 'forged' },
    { hareLinkSlug: 'x' },
    { assetIssuer: f.relay },
    { memoHex: '00' },
  ])
    expect(f.service.authorize({ ...body, ...changed })).toMatchObject({ status: 403 });
  expect(f.service.authorize({ orderId: 'hare-unknown' })).toMatchObject({ status: 403 });
  const resumed = new HareLinkCheckout(f.options);
  expect(resumed.authorize(body)).toMatchObject({ managed: true });
  expect(f.run).toHaveBeenCalledExactlyOnceWith(f.slug, true);
});
it('does not relay before confirmed pool funding and never reports pool funding as HareLink completion', async () => {
  const f = fixture();
  await f.service.prepare(f.slug);
  await f.service.tick();
  expect(f.run).toHaveBeenCalledTimes(1);
  f.ctx.fundingHash = 'pool-hash';
  f.ctx.status = 'completed';
  expect(f.service.view(f.id)).toMatchObject({
    status: 'payment_received',
    txHash: null,
    fundingTxHash: 'pool-hash',
  });
  await f.service.tick();
  expect(f.service.view(f.id)).toMatchObject({
    status: 'completed',
    txHash: 'final-harelink-hash',
  });
  await f.service.tick();
  expect(f.run).toHaveBeenCalledTimes(2);
});
it('keeps uncertain funded payments in review and refuses a second unresolved request', async () => {
  const f = fixture();
  await f.service.prepare(f.slug);
  f.ctx.fundingHash = 'pool-hash';
  f.run.mockRejectedValueOnce(Error('timeout'));
  await f.service.tick();
  expect(f.service.view(f.id)).toMatchObject({ status: 'review', txHash: null });
  await expect(f.service.prepare('BBBB12345678')).rejects.toThrow('Another HareLink');
});
it('requires a server-issued session before preparing a HareLink checkout', async () => {
  const f = fixture(),
    app = Fastify();
  f.service.register(app);
  expect(
    (await app.inject({ method: 'POST', url: `/harelink/checkout/${f.slug}` })).statusCode,
  ).toBe(401);
  expect(f.run).not.toHaveBeenCalled();
  const session = mintSessionToken('test-session', Math.floor(Date.now() / 1000), 60);
  const res = await app.inject({
    method: 'POST',
    url: `/harelink/checkout/${f.slug}`,
    headers: { 'x-troia-session': session.token },
  });
  expect(res.statusCode).toBe(200);
  expect(res.json().sep7).toContain(f.wallet);
  await app.close();
});

it('does not forward a funded order while its bank receipt is under review', async () => {
  const f = fixture();
  await f.service.prepare(f.slug);
  f.ctx.fundingHash = 'pool-hash';
  f.ctx.status = 'review';
  await f.service.tick();
  expect(f.run).toHaveBeenCalledTimes(1);
  expect(f.service.view(f.id)).toMatchObject({ status: 'review', txHash: null });
});
