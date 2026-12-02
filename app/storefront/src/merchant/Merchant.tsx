import { useEffect, useState } from 'react';
import { getNetwork, isConnected, requestAccess, signTransaction } from '@stellar/freighter-api';
import './merchant.css';
import { TESTNET_PASSPHRASE as TESTNET } from '../config';

const API = import.meta.env.VITE_BACKEND_URL ?? '/api';
async function bounded<T>(request: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(message)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
interface Order {
  orderId: string;
  title: string;
  reference: string;
  amountUsdc: string;
  merchant: string;
  checkoutUrl: string;
  sep7: string;
  status: string;
  acceptanceDeadline: number;
  txHash?: string | null;
  fundingTxHash?: string | null;
  returnTxHash?: string | null;
}
const copy: Record<string, string> = {
  pending: 'Ödeme bekleniyor',
  processing: 'Ödeme doğrulanıyor',
  payment_received: 'Ödeme alındı · escrow hazırlanıyor',
  awaiting_acceptance: 'Satıcı kabulü bekleniyor',
  completed: 'Tamamlandı',
  expired_returned: 'Süre doldu · USDC havuza döndü',
  failed: 'Ödeme başarısız',
  review: 'İnceleme gerekli',
};
async function api<T>(path: string, token = '', body?: unknown): Promise<T> {
  const r = await fetch(`${API}${path}`, {
    signal: AbortSignal.timeout(20_000),
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await r.json().catch(() => {
    throw Error('Sunucuya ulaşılamadı. Kısa süre sonra yeniden deneyin.');
  });
  if (!r.ok) throw Error(data.error ?? 'İstek tamamlanamadı');
  return data;
}
async function sign(xdr: string, wallet: string) {
  const network = await getNetwork();
  if (network.networkPassphrase !== TESTNET)
    throw Error('Freighter ağını Stellar Testnet olarak değiştirin.');
  const signed = await signTransaction(xdr, { networkPassphrase: TESTNET, address: wallet });
  if (signed.error || !signed.signedTxXdr)
    throw Error(signed.error?.message ?? 'İmza iptal edildi');
  return signed.signedTxXdr;
}
function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main className="merchant-page">
      <header>
        <a href="/">TROIA</a>
        <nav>
          <a href="/merchant">Satıcı paneli</a>
          <a
            href="https://github.com/Foreveranka/Troia/blob/main/docs/merchant-integration.md"
            target="_blank"
            rel="noreferrer"
          >
            Entegrasyon rehberi ↗
          </a>
        </nav>
        <span>STELLAR TESTNET</span>
      </header>
      {children}
      <footer>Test ortamı · Kart ve banka tahsilatı sandbox’tır. Gerçek para göndermeyin.</footer>
    </main>
  );
}
export default function Merchant() {
  const [token, setToken] = useState(''),
    [wallet, setWallet] = useState(''),
    [orders, setOrders] = useState<Order[]>([]),
    [name, setName] = useState(''),
    [reference, setReference] = useState(''),
    [title, setTitle] = useState(''),
    [amount, setAmount] = useState('1.00'),
    [minutes, setMinutes] = useState('60'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [link, setLink] = useState('');
  useEffect(() => {
    if (!token) return;
    let active = true;
    let loading = false;
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const r = await api<{ orders: Order[] }>('/merchant/orders', token);
        if (active) setOrders(r.orders);
      } catch (e) {
        if (active) setError(String(e));
      } finally {
        loading = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [token]);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'İşlem tamamlanamadı');
    } finally {
      setBusy(false);
    }
  }
  async function connect() {
    await run(async () => {
      const hint =
        'Bu tarayıcıda Freighter bulunamadı. Freighter kurulu Chrome tarayıcısını kullanın.';
      const connected = await bounded(isConnected(), 4000, hint);
      if (!connected.isConnected) throw Error(hint);
      const access = await bounded(
        requestAccess(),
        60_000,
        'Freighter isteği zaman aşımına uğradı. Cüzdanı açıp yeniden deneyin.',
      );
      if (access.error || !access.address) throw Error('Freighter bağlantısı kurulamadı');
      const challenge = await api<{ challengeId: string; xdr: string }>(
        '/merchant/auth/challenge',
        '',
        { wallet: access.address },
      );
      const signedXdr = await sign(challenge.xdr, access.address);
      const auth = await api<{ token: string; wallet: string }>('/merchant/auth/verify', '', {
        challengeId: challenge.challengeId,
        signedXdr,
        name: name || 'Troia Merchant',
        origin: window.location.origin,
      });
      setToken(auth.token);
      setWallet(auth.wallet);
    });
  }
  async function create() {
    await run(async () => {
      if (!/^\d+(\.\d{1,7})?$/.test(amount)) throw Error('Geçerli bir USDC tutarı yazın.');
      const [whole, fraction = ''] = amount.split('.');
      const stroops = BigInt(whole!) * 10_000_000n + BigInt(fraction.padEnd(7, '0'));
      const result = await api<Order>('/merchant/orders', token, {
        reference,
        title,
        amountStroops: stroops.toString(),
        acceptanceSeconds: Number(minutes) * 60,
      });
      setLink(result.checkoutUrl);
      setOrders((await api<{ orders: Order[] }>('/merchant/orders', token)).orders);
    });
  }
  async function accept(o: Order) {
    await run(async () => {
      const tx = await api<{ xdr: string }>(`/merchant/orders/${o.orderId}/accept`, token, {});
      const signedXdr = await sign(tx.xdr, wallet);
      await api(`/merchant/orders/${o.orderId}/accept`, token, { signedXdr });
    });
  }
  return (
    <Frame>
      <section className="merchant-hero">
        <p className="eyebrow">SATICILAR İÇİN TROIA</p>
        <h1>
          Yerel ödeme.
          <br />
          <em>Küresel teslimat.</em>
        </h1>
        <p>
          Sipariş oluşturun. Müşteriniz kart veya IBAN ile test ödemesini yapsın. Hazır olduğunuzda
          siparişi kabul edip USDC’yi alın.
        </p>
      </section>
      {error ? (
        <p className="merchant-error" role="alert">
          {error}
        </p>
      ) : null}
      {!token ? (
        <section className="merchant-card">
          <h2>Mağazanızı bağlayın</h2>
          <label>
            Mağaza adı
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Mağazanız"
              maxLength={80}
            />
          </label>
          <button disabled={busy} onClick={() => void connect()}>
            {busy ? 'Bağlanıyor…' : 'Freighter ile bağlan ↗'}
          </button>
          <p>
            Giriş imzası zincire gönderilmez ve ödeme yapmaz. Test USDC alabilen kendi cüzdanınızı
            kullanın.
          </p>
        </section>
      ) : (
        <>
          <section className="merchant-card">
            <div className="merchant-row">
              <p className="merchant-address">{wallet}</p>
              <button
                className="subtle"
                onClick={() =>
                  void run(async () => {
                    await api('/merchant/auth/logout', token, {});
                    setToken('');
                    setOrders([]);
                  })
                }
              >
                Çıkış
              </button>
            </div>
            <details>
              <summary>Sunucu entegrasyon anahtarı</summary>
              <p>
                Bu anahtar sipariş oluşturur ve siparişlerinizi okur. Tarayıcı koduna veya GitHub’a
                koymayın. Satıcı kabulü ayrıca cüzdan imzası ister.
              </p>
              <button className="subtle" onClick={() => void navigator.clipboard.writeText(token)}>
                Anahtarı kopyala
              </button>
            </details>
          </section>
          <section className="merchant-card">
            <h2>Bir ödeme bağlantısı oluşturun</h2>
            <div className="merchant-grid">
              <label>
                Sipariş referansı
                <input
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="ORDER-001"
                  maxLength={100}
                />
              </label>
              <label>
                Açıklama
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Ürün veya hizmet"
                  maxLength={120}
                />
              </label>
              <label>
                Tutar · USDC
                <input
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  inputMode="decimal"
                />
              </label>
              <label>
                Kabul süresi · dakika
                <input
                  type="number"
                  min="1"
                  max="1440"
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value)}
                />
              </label>
            </div>
            <button disabled={busy || !reference} onClick={() => void create()}>
              Ödeme bağlantısı oluştur ↗
            </button>
            {link ? (
              <p>
                <a href={link} target="_blank" rel="noreferrer">
                  Müşteri ödeme sayfasını aç ↗
                </a>
              </p>
            ) : null}
          </section>
          <section className="merchant-card">
            <h2>Siparişleriniz</h2>
            {orders.length === 0 ? (
              <p>Henüz sipariş yok.</p>
            ) : (
              orders.map((o) => (
                <article className="merchant-order" key={o.orderId}>
                  <div>
                    <strong>{o.title || o.reference}</strong>
                    <p>
                      {o.reference} · {o.amountUsdc} USDC
                    </p>
                    <span className="merchant-status">{copy[o.status] ?? o.status}</span>
                    <p>
                      Kabul için son zaman:{' '}
                      {new Date(o.acceptanceDeadline * 1000).toLocaleString('tr-TR')}
                    </p>
                  </div>
                  <div className="merchant-actions">
                    <a href={o.checkoutUrl} target="_blank" rel="noreferrer">
                      Ödeme sayfası ↗
                    </a>
                    {o.status === 'awaiting_acceptance' ? (
                      <button
                        disabled={busy || Date.now() >= o.acceptanceDeadline * 1000}
                        onClick={() => void accept(o)}
                      >
                        Siparişi kabul et
                      </button>
                    ) : null}
                    {o.txHash ? (
                      <a
                        href={`https://stellar.expert/explorer/testnet/tx/${o.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Teslimat işlemi ↗
                      </a>
                    ) : null}
                    {o.returnTxHash ? (
                      <a
                        href={`https://stellar.expert/explorer/testnet/tx/${o.returnTxHash}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Havuza dönüş işlemi ↗
                      </a>
                    ) : null}
                  </div>
                  {o.status === 'expired_returned' ? (
                    <p>
                      USDC kaynak havuza döndü. Kart/IBAN’a TL iadesi tamamlanmış değildir; inceleme
                      gerekir.
                    </p>
                  ) : null}
                </article>
              ))
            )}
          </section>
        </>
      )}
    </Frame>
  );
}
export function Checkout() {
  const cap = window.location.pathname.split('/').pop() ?? '';
  const [order, setOrder] = useState<Order | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let loading = false;
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const data = await api<Order>(`/merchant/checkout/${encodeURIComponent(cap)}`);
        if (active) {
          setOrder(data);
          setError('');
        }
      } catch (e) {
        if (active) setError(String(e));
      } finally {
        loading = false;
      }
    };
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [cap]);
  return (
    <Frame>
      <section className="merchant-hero">
        <p className="eyebrow">SİPARİŞİNİZ İÇİN TROIA</p>
        <h1>
          {order?.status === 'completed'
            ? 'Ödemeniz'
            : order?.status === 'expired_returned'
              ? 'Kabul süresi'
              : 'Alışverişinize'}
          <br />
          <em>
            {order?.status === 'completed'
              ? 'tamamlandı.'
              : order?.status === 'expired_returned'
                ? 'doldu.'
                : 'devam edin.'}
          </em>
        </h1>
      </section>
      {error ? (
        <p role="alert" className="merchant-error">
          {error}
        </p>
      ) : null}
      {order ? (
        <section className="merchant-card">
          <p className="eyebrow">{copy[order.status] ?? order.status}</p>
          <h2>{order.title}</h2>
          <p className="checkout-total">
            {order.amountUsdc} <small>USDC</small>
          </p>
          <p className="merchant-address">Satıcı: {order.merchant}</p>
          <p>
            Son kabul zamanı: {new Date(order.acceptanceDeadline * 1000).toLocaleString('tr-TR')}
          </p>
          {order.status === 'completed' ? (
            <p>Satıcı siparişi kabul etti ve USDC cüzdanına ulaştı.</p>
          ) : null}
          {order.txHash ? (
            <a
              href={`https://stellar.expert/explorer/testnet/tx/${order.txHash}`}
              target="_blank"
              rel="noreferrer"
            >
              Ödeme kanıtını görüntüle ↗
            </a>
          ) : null}
          {!['completed', 'expired_returned', 'failed', 'review'].includes(order.status) ? (
            <>
              <p>
                Troia eklentisinin ödeme alanından kart veya IBAN seçin. Ödemeniz doğrulandıktan
                sonra USDC, satıcı siparişi kabul edene kadar escrow’da bekler.
              </p>
              <a href={order.sep7} hidden aria-hidden="true" tabIndex={-1}>
                Troia payment request
              </a>
              <a className="merchant-install" href="/#install">
                Troia eklentisini yükle ↗
              </a>
            </>
          ) : null}
          {order.returnTxHash ? (
            <a
              href={`https://stellar.expert/explorer/testnet/tx/${order.returnTxHash}`}
              target="_blank"
              rel="noreferrer"
            >
              Havuza dönüş kanıtı ↗
            </a>
          ) : null}
          {order.status === 'expired_returned' ? (
            <p>
              USDC kaynak havuza döndü. Kart/IBAN’a TL iadesi için inceleme gerekir; yeniden ödeme
              göndermeyin.
            </p>
          ) : null}
        </section>
      ) : (
        <p>Ödeme bilgileri yükleniyor…</p>
      )}
    </Frame>
  );
}
