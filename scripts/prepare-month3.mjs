// Testnet only. Keys stay in a mode-0600 ignored file; stdout is public identifiers only.
import { createRequire } from 'node:module';
import { parseEnv } from 'node:util';
import { existsSync, readFileSync, writeFileSync, appendFileSync, chmodSync } from 'node:fs';
const require = createRequire(new URL('../packages/composition/package.json', import.meta.url));
const { Keypair, Horizon } = require('@stellar/stellar-sdk');
const file = '.env.month3';
const dep = JSON.parse(readFileSync('deployment.testnet.json', 'utf8'));
let env;
if (existsSync(file)) env = parseEnv(readFileSync(file, 'utf8'));
else {
  env = {
    ...parseEnv(readFileSync('.env.anchor', 'utf8')),
    ...parseEnv(readFileSync('.env.bank-sandbox', 'utf8')),
    TROIA_OPERATOR_SECRET: Keypair.random().secret(),
    TROIA_KEEPER_SECRET: Keypair.random().secret(),
    TROIA_FUNDING_MODE: 'manual',
    TROIA_PUBLIC_ORIGIN: 'https://troiapay.xyz',
    TROIA_CALLBACK_URL: 'https://api.troiapay.xyz/return',
    HOST: '127.0.0.1',
    PORT: '3108',
  };
  delete env.TROIA_CHANNEL_SECRETS;
  writeFileSync(
    file,
    Object.entries(env)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join('\n') + '\n',
    { mode: 0o600, flag: 'wx' },
  );
}
chmodSync(file, 0o600);
const horizon = new Horizon.Server('https://horizon-testnet.stellar.org');
for (const [field, purpose] of [
  ['TROIA_OPERATOR_SECRET', 'Month 3 payout operator'],
  ['TROIA_KEEPER_SECRET', 'Month 3 escrow keeper; fee account only'],
]) {
  const key = Keypair.fromSecret(env[field]);
  try {
    await horizon.loadAccount(key.publicKey());
  } catch (e) {
    if (e.response?.status !== 404) throw e;
    const r = await fetch(`https://friendbot.stellar.org?addr=${key.publicKey()}`);
    if (!r.ok) throw Error('Friendbot unavailable');
  }
  console.log(`${purpose}: ${key.publicKey()}`);
  const ledger = process.env.TROIA_WALLET_LEDGER;
  if (ledger && !readFileSync(ledger, 'utf8').includes(key.publicKey()))
    appendFileSync(
      ledger,
      `\n- Troia ${purpose}; Stellar Testnet; ${key.publicKey()}; ${new Date().toISOString()}; test account, not prize wallet. Private configuration: ${file}.\n`,
    );
}
dep.operatorPublic = Keypair.fromSecret(env.TROIA_OPERATOR_SECRET).publicKey();
writeFileSync('deployment.month3-testnet.json', JSON.stringify(dep, null, 2) + '\n');
console.log(
  'Private configuration prepared; public deployment proposal: deployment.month3-testnet.json',
);
