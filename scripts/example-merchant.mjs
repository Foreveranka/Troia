// Server-side example: the integration key never enters the browser.
import { createServer } from 'node:http';
const base = process.env.TROIA_API_URL || 'https://troiapay.xyz/api';
const token = process.env.TROIA_MERCHANT_API_KEY;
if (!token) throw Error('Set TROIA_MERCHANT_API_KEY from the merchant panel');
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Example merchant · Troia Testnet</title><style>body{background:#f5f0e5;color:#102037;font:18px Arial;max-width:720px;margin:80px auto;padding:24px}h1{font:54px Georgia}button{background:#102037;color:#fff;padding:18px;border:0;cursor:pointer}p{line-height:1.7}</style><small>EXAMPLE MERCHANT · STELLAR TESTNET</small><h1>A separate checkout.<br>Powered by Troia.</h1><p>Sample notebook · 0.10 test USDC</p><form method="post" action="/checkout"><button>Pay with Troia ↗</button></form><p>Demonstration integration. No real products or fiat payments.</p></html>`;
createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(html);
      return;
    }
    if (req.method === 'POST' && req.url === '/checkout') {
      const reference = `notebook-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const response = await fetch(`${base}/merchant/orders`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reference,
          title: 'Sample notebook',
          amountStroops: '1000000',
          acceptanceSeconds: 3600,
        }),
      });
      const order = await response.json();
      if (!response.ok) throw Error('Checkout unavailable');
      res.writeHead(303, { Location: order.checkoutUrl });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  } catch {
    res.writeHead(502);
    res.end('Checkout temporarily unavailable. Please retry.');
  }
}).listen(Number(process.env.PORT || 5180), '127.0.0.1', () =>
  console.log('Example merchant: http://127.0.0.1:5180'),
);
