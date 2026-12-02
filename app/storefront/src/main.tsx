import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';

const App = lazy(() => import('./App.tsx'));
import Landing from './anchor/Landing';
const WalletApproval = lazy(() => import('./anchor/WalletApproval'));
const Merchant = lazy(() => import('./merchant/Merchant'));
const Checkout = lazy(() => import('./merchant/Merchant').then((m) => ({ default: m.Checkout })));
const path = window.location.pathname.replace(/\/$/, '') || '/';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={<p>Loading Troia…</p>}>
      {path === '/store' ? (
        <App />
      ) : path === '/wallet' ? (
        <WalletApproval />
      ) : path === '/merchant' ? (
        <Merchant />
      ) : path.startsWith('/checkout/') ? (
        <Checkout />
      ) : (
        <Landing />
      )}
    </Suspense>
  </StrictMode>,
);
