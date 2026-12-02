import { expect, it } from 'vitest';
import { Account, Keypair } from '@stellar/stellar-sdk';
import {
  linkSlug,
  validateLink,
  buildRelayPayment,
  validateRelayEnvelope,
} from '../../../scripts/harelink-testnet-lib.mjs';
const receiver = Keypair.random(),
  relay = Keypair.random(),
  issuer = Keypair.random().publicKey();
const link = {
  slug: 'XLeXjL0gAAxx',
  destination: receiver.publicKey(),
  asset: { type: 'credit_alphanum', code: 'USDC', issuer },
  amount: '0.1',
  memo: 'PLWZSPG3HS9TZ55W',
  status: 'pending',
  createdAt: '2026-01-01T00:00:00Z',
  expiresAt: null,
};
it('accepts only the exact HareLink origin and payment URL shape', () => {
  expect(linkSlug('https://stellar-paylink-lac.vercel.app/pay/XLeXjL0gAAxx')).toBe(link.slug);
  for (const value of [
    'https://example.com/pay/XLeXjL0gAAxx',
    'https://stellar-paylink-lac.vercel.app/pay/XLeXjL0gAAxx?destination=x',
    'http://stellar-paylink-lac.vercel.app/pay/XLeXjL0gAAxx',
  ])
    expect(() => linkSlug(value)).toThrow();
});
it('bounds the fixture to the expected test asset, memo, deadline and at most 0.1 USDC', () => {
  expect(validateLink(link, link.slug, issuer).amountStroops).toBe('1000000');
  for (const change of [
    { amount: '0.1000001' },
    { asset: { ...link.asset, issuer: relay.publicKey() } },
    { status: 'paid' },
    { memo: '' },
    { expiresAt: '2026-01-01T00:00:00Z' },
  ])
    expect(() => validateLink({ ...link, ...change }, link.slug, issuer)).toThrow();
});
it('persists a separately signed classic Payment with the exact HareLink memo and rejects altered envelopes', () => {
  const expected = validateLink(link, link.slug, issuer),
    saved = buildRelayPayment(new Account(relay.publicKey(), '100'), relay, expected);
  const tx = validateRelayEnvelope(saved, relay, expected);
  expect(tx.memo.type).toBe('text');
  expect(Buffer.from(tx.memo.value).toString('utf8')).toBe(link.memo);
  expect(tx.operations).toHaveLength(1);
  expect(tx.operations[0].type).toBe('payment');
  expect(() => validateRelayEnvelope(saved, relay, { ...expected, memo: 'PLOTHER' })).toThrow();
  expect(() =>
    validateRelayEnvelope({ ...saved, hash: '0'.repeat(64) }, relay, expected),
  ).toThrow();
  expect(() =>
    buildRelayPayment(new Account(receiver.publicKey(), '100'), receiver, expected),
  ).toThrow();
});
