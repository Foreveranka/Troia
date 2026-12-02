// Testnet-only bridge for the actual HareLink deployment. The worker never simulates the buyer's bank leg.
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { verifySessionToken, type MerchantCheckout } from '@troia/backend';
import { deriveIds } from '@troia/core';
import { OrderDb } from './order-db.js';
const ORIGIN = 'https://stellar-paylink-lac.vercel.app';
const SLUG = /^[A-Za-z0-9]{12}$/;
interface State {
  orderId: string;
  relay: string;
  verified: boolean;
  classic?: { hash: string };
  expected: {
    destination: string;
    issuer: string;
    amount: string;
    amountStroops: string;
    memo: string;
    expiresAt: string | null;
  };
}
interface Binding {
  slug: string;
  token: string;
  review: boolean;
}
interface Context {
  status?: string;
  fundingHash: string | null;
  paidPriceTry: string | null;
}
interface Options {
  db: OrderDb;
  stateDir: string;
  secretPath: string;
  script: string;
  cwd: string;
  deploymentPath: string;
  sessionSecret: string;
  context: (id: string) => Context;
  run?: (slug: string, prepare: boolean) => Promise<void>;
}
export class HareLinkCheckout implements MerchantCheckout {
  private busy = false;
  constructor(private readonly options: Options) {
    options.db.run(
      'CREATE TABLE IF NOT EXISTS harelink_bindings (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
    );
  }
  private binding(id: string): Binding | undefined {
    const r = this.options.db.get('SELECT data FROM harelink_bindings WHERE id=?', id);
    return r ? (JSON.parse(String(r.data)) as Binding) : undefined;
  }
  private save(id: string, b: Binding) {
    this.options.db.run(
      'INSERT INTO harelink_bindings VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
      id,
      JSON.stringify(b),
    );
  }
  private state(slug: string): State {
    if (!SLUG.test(slug)) throw Error('Invalid HareLink slug');
    return JSON.parse(readFileSync(join(this.options.stateDir, `${slug}.json`), 'utf8')) as State;
  }
  private async run(slug: string, prepare: boolean) {
    if (this.options.run) return this.options.run(slug, prepare);
    await promisify(execFile)(process.execPath, [this.options.script, `${ORIGIN}/pay/${slug}`], {
      cwd: this.options.cwd,
      timeout: prepare ? 50_000 : 300_000,
      killSignal: 'SIGTERM',
      maxBuffer: 1024 * 1024,
      // No operator, keeper, bank or PSP credentials enter the relay worker.
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        RUN_HARELINK_TESTNET: '1',
        HARELINK_FUNDING_MODE: 'external',
        HARELINK_PREPARE_ONLY: prepare ? '1' : '0',
        TROIA_DEPLOYMENT_PATH: this.options.deploymentPath,
        TROIA_HARELINK_STATE_DIR: this.options.stateDir,
        TROIA_HARELINK_RELAY_SECRET_PATH: this.options.secretPath,
      },
    });
  }
  async prepare(slug: string) {
    if (!SLUG.test(slug)) throw Error('Invalid HareLink slug');
    if (this.busy) throw Error('HareLink relay busy; retry the same link');
    this.busy = true;
    try {
      // A single dedicated relay and at most one unresolved test payment.
      for (const name of readdirSync(this.options.stateDir)) {
        if (
          /^[A-Za-z0-9]{12}\.json$/.test(name) &&
          name !== `${slug}.json` &&
          !this.state(name.slice(0, -5)).verified
        )
          throw Error('Another HareLink payment requires completion or review');
      }
      await this.run(slug, true);
      const state = this.state(slug);
      if (state.verified) throw Error('HareLink already paid');
      const binding = this.binding(state.orderId) ?? {
        slug,
        token: randomBytes(32).toString('hex'),
        review: false,
      };
      this.save(state.orderId, binding);
      const p = new URLSearchParams({
        destination: state.expected.destination,
        amount: state.expected.amount,
        asset_code: 'USDC',
        asset_issuer: state.expected.issuer,
        memo: state.orderId,
        memo_type: 'MEMO_TEXT',
        troia_harelink: slug,
        troia_harelink_token: binding.token,
      });
      return {
        sep7: `web+stellar:pay?${p}`,
        network: 'stellar-testnet',
        paymentUrl: `${ORIGIN}/pay/${slug}`,
      };
    } finally {
      this.busy = false;
    }
  }
  authorize(body: Record<string, unknown>) {
    const id = typeof body.orderId === 'string' ? body.orderId : '';
    const binding = this.binding(id);
    if (!binding)
      return body.hareLinkSlug !== undefined || id.startsWith('hare-')
        ? { error: 'HareLinkBindingRequired', status: 403 }
        : { body, managed: false };
    const state = this.state(binding.slug),
      e = state.expected;
    if (
      body.hareLinkSlug !== binding.slug ||
      body.hareLinkToken !== binding.token ||
      body.destination !== e.destination ||
      body.amountStroops !== e.amountStroops ||
      body.assetIssuer !== e.issuer ||
      body.memoHex !== deriveIds(id, e.destination, BigInt(e.amountStroops)).memoHex
    )
      return { error: 'HareLinkRequestMismatch', status: 403 };
    const ctx = this.options.context(id);
    if (
      !ctx.status &&
      (state.verified || (e.expiresAt !== null && Date.parse(e.expiresAt) <= Date.now()))
    )
      return { error: 'HareLinkClosed', status: 409 };
    return { body: { ...body, destination: state.relay }, managed: true };
  }
  view(id: string): Record<string, unknown> | undefined {
    const b = this.binding(id);
    if (!b) return undefined;
    const s = this.state(b.slug),
      ctx = this.options.context(id);
    return {
      status:
        ctx.status === 'review'
          ? 'review'
          : s.verified
            ? 'completed'
            : b.review
              ? 'review'
              : ctx.fundingHash
                ? 'payment_received'
                : (ctx.status ?? 'pending'),
      txHash: s.verified ? (s.classic?.hash ?? null) : null,
      fundingTxHash: ctx.fundingHash,
      hareLinkUrl: `${ORIGIN}/pay/${b.slug}`,
    };
  }
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const row of this.options.db.all('SELECT id,data FROM harelink_bindings')) {
        const id = String(row.id),
          b = JSON.parse(String(row.data)) as Binding;
        const ctx = this.options.context(id);
        if (
          this.state(b.slug).verified ||
          !ctx.fundingHash ||
          ctx.status === 'review' ||
          ctx.status === 'failed'
        )
          continue;
        try {
          await this.run(b.slug, false);
          b.review = false;
        } catch {
          b.review = true;
        }
        this.save(id, b);
      }
    } finally {
      this.busy = false;
    }
  }
  register(app: FastifyInstance) {
    app.post<{ Params: { slug: string } }>(
      '/harelink/checkout/:slug',
      { config: { rateLimit: { max: 10, timeWindow: 60_000 } } },
      async (req, reply) => {
        const token = req.headers['x-troia-session'];
        if (
          typeof token !== 'string' ||
          !verifySessionToken(this.options.sessionSecret, token, Math.floor(Date.now() / 1000))
        )
          return reply.code(401).send({ error: 'SessionRequired' });
        try {
          return await this.prepare(req.params.slug);
        } catch {
          return reply.code(409).send({ error: 'HareLinkUnavailableOrBusy' });
        }
      },
    );
    // Raw funding evidence for the relay worker. Public status remains non-complete until HareLink verifies.
    app.get<{ Params: { id: string } }>('/harelink/funding/:id', async (req, reply) => {
      if (!this.binding(req.params.id)) return reply.code(404).send({ error: 'NotFound' });
      const c = this.options.context(req.params.id);
      return {
        orderId: req.params.id,
        status:
          c.status === 'review' || c.status === 'failed'
            ? c.status
            : c.fundingHash
              ? 'completed'
              : (c.status ?? 'pending'),
        txHash: c.fundingHash,
        paidPriceTry: c.paidPriceTry,
      };
    });
  }
}
