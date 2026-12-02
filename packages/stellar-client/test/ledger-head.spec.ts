import { afterEach, expect, it, vi } from 'vitest';
import { SorobanRpcAdapter } from '../src/rpc-adapter.js';
const adapter = new SorobanRpcAdapter('http://localhost:8000', 'test', { allowHttp: true });
afterEach(() => vi.unstubAllGlobals());
it('reads validated ledger head fields without decoding protocol-specific SCP extensions', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        id: 1,
        result: { sequence: 100, closeTime: '1700000000', scpValue: 'new-protocol-xdr' },
      }),
    })),
  );
  expect(await adapter.latestLedger()).toEqual({ sequence: 100, closeTimeUnix: 1700000000 });
});
it.each([
  { id: 1, result: { sequence: -1, closeTime: '1700000000' } },
  { id: 1, result: { sequence: 100, closeTime: 'NaN' } },
  { id: 1, error: { code: -1 } },
  { id: 2, result: { sequence: 100, closeTime: '1700000000' } },
])('rejects malformed or mismatched ledger replies: %j', async (body) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => body })),
  );
  await expect(adapter.latestLedger()).rejects.toThrow();
});
