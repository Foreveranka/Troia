import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { USDC_ISSUER } from '../src/lib/deployment.generated';
import { evaluate } from '../src/lib/adapter';
import { buildIntentBody } from '../src/lib/intent';
import { installChromeStub } from './fakes/chrome';
vi.mock('../src/lib/derive-memo', () => ({ deriveMemoHex: vi.fn(async () => 'a'.repeat(64)) }));
const slug = 'aBCd12345678';
const receiver = 'GA4WBDANMT6MF6VMFFKMZIR6QE2XBEETNHANAMRBQC2XGSST3GRNIESX';
const uri = `web+stellar:pay?destination=${receiver}&amount=0.1&asset_code=USDC&asset_issuer=${USDC_ISSUER}&memo=hare-${slug}&troia_harelink=${slug}&troia_harelink_token=cap`;
let stub: ReturnType<typeof installChromeStub>;
beforeEach(() => {
  vi.resetModules();
  document.body.innerHTML = '';
  stub = installChromeStub();
});
afterEach(() => {
  stub.uninstall();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});
it('carries HareLink binding and displays the actual payee rather than the relay', async () => {
  const body = await buildIntentBody(evaluate(uri)!);
  expect(body).toMatchObject({
    ok: true,
    body: {
      orderId: `hare-${slug}`,
      destination: receiver,
      hareLinkSlug: slug,
      hareLinkToken: 'cap',
    },
  });
});
it('detects the original HareLink URL without a SEP-7 anchor and starts no payment on load', async () => {
  vi.stubGlobal('location', {
    origin: 'https://stellar-paylink-lac.vercel.app',
    pathname: `/pay/${slug}`,
  });
  stub.sendMessage.mockImplementation((msg, cb) => {
    if (msg.type === 'TROIA_HARELINK') cb({ ok: true, sep7: uri });
    else cb({ ok: false });
  });
  document.body.innerHTML = '<h1>HareLink</h1><button>Pay with Freighter</button>';
  await import('../src/content');
  expect(document.querySelector('h1')?.textContent).toBe('HareLink');
  expect(document.querySelector('a')).toBeNull();
  expect(document.getElementById('troia-pay-banner-host')?.shadowRoot?.textContent).toContain(
    '0.1',
  );
  expect(stub.sendMessage.mock.calls.map((c) => c[0].type)).toContain('TROIA_HARELINK');
  expect(stub.sendMessage.mock.calls.map((c) => c[0].type)).not.toContain('TROIA_INTENT');
});
it('offers no payment when the server rejects a changed or paid HareLink request', async () => {
  vi.stubGlobal('location', {
    origin: 'https://stellar-paylink-lac.vercel.app',
    pathname: `/pay/${slug}`,
  });
  stub.sendMessage.mockImplementation((_msg, cb) =>
    cb({ ok: false, error: 'HareLinkUnavailable' }),
  );
  await import('../src/content');
  expect(document.getElementById('troia-pay-banner-host')).toBeNull();
});
