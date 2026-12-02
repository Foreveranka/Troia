import { randomBytes } from 'node:crypto';
import type {
  BankTransferProvider,
  BankTransferInstructions,
  BankTransferRequest,
  BankTransferObservation,
  Quote,
} from '@troia/backend';
import { OrderDb } from './order-db.js';

function sameInstructions(stored: string, details: BankTransferInstructions): boolean {
  const expected = JSON.parse(stored) as Record<string, unknown>;
  return Object.entries(expected).every(
    ([k, v]) => (details as unknown as Record<string, unknown>)[k] === v,
  );
}

/** Explicit test fixture, not a bank or SEP anchor. Only testnet composition can enable it. */
export class LocalBankSandbox implements BankTransferProvider {
  constructor(
    private readonly db: OrderDb,
    private readonly now = () => Math.floor(Date.now() / 1000),
  ) {
    db.run(
      'CREATE TABLE IF NOT EXISTS local_bank_sandbox (id TEXT PRIMARY KEY, request TEXT NOT NULL, instructions TEXT NOT NULL, received INTEGER)',
    );
  }
  async quote(amount: bigint): Promise<Quote> {
    // Stable demo conversion: 1 test USDC = 50 test TRY. Never a market quote.
    if (amount <= 0n) throw Error('Invalid amount');
    const userTryKurus = (amount * 5000n + 9_999_999n) / 10_000_000n;
    return {
      userTryKurus,
      paidPriceTry: `${userTryKurus / 100n}.${(userTryKurus % 100n).toString().padStart(2, '0')}`,
      appliedRateStroops: 500_000_000n,
      oracleMidE7: 500_000_000n,
      spreadBps: 0,
      spreadRevenueKurus: 0n,
      pspCostKurus: 0n,
    };
  }
  async create(request: BankTransferRequest): Promise<BankTransferInstructions> {
    const old = this.db.get(
      'SELECT request,instructions FROM local_bank_sandbox WHERE id=?',
      request.idempotencyKey,
    );
    if (old) {
      if (JSON.stringify(request) !== old.request) throw Error('Sandbox reference conflict');
      return JSON.parse(old.instructions as string) as BankTransferInstructions;
    }
    // Bank code 00000 deliberately does not identify a real receiving bank.
    const bban = '0'.repeat(22);
    const checksum = (98n - (BigInt(`${bban}292700`) % 97n)).toString().padStart(2, '0');
    const details: BankTransferInstructions = {
      providerId: 'troia-sandbox',
      transferId: request.idempotencyKey,
      orderId: request.orderId,
      reference: request.reference,
      iban: `TR${checksum}${bban}`,
      beneficiary: 'TROIA TEST SANDBOX — DO NOT SEND MONEY',
      amountTry: request.amountTry,
      currency: 'TRY',
      expiresAtUnix: request.expiresAtUnix,
      sandboxToken: randomBytes(32).toString('hex'),
    };
    this.db.run(
      'INSERT INTO local_bank_sandbox VALUES(?,?,?,NULL)',
      request.idempotencyKey,
      JSON.stringify(request),
      JSON.stringify(details),
    );
    return details;
  }
  async simulate(details: BankTransferInstructions): Promise<void> {
    const row = this.db.get(
      'SELECT instructions,received FROM local_bank_sandbox WHERE id=?',
      details.transferId,
    );
    if (!row || !sameInstructions(row.instructions as string, details))
      throw Error('Sandbox capability mismatch');
    if (row.received !== null) return;
    if (this.now() >= details.expiresAtUnix) throw Error('Sandbox transfer expired');
    this.db.run(
      'UPDATE local_bank_sandbox SET received=? WHERE id=?',
      this.now(),
      details.transferId,
    );
  }
  async retrieve(details: BankTransferInstructions): Promise<BankTransferObservation> {
    const row = this.db.get(
      'SELECT instructions,received FROM local_bank_sandbox WHERE id=?',
      details.transferId,
    );
    if (!row || !sameInstructions(row.instructions as string, details))
      throw Error('Unknown sandbox transfer');
    const received = row.received === null ? null : Number(row.received);
    return {
      providerId: details.providerId,
      transferId: details.transferId,
      orderId: details.orderId,
      reference: details.reference,
      currency: 'TRY',
      status:
        received !== null
          ? 'received'
          : this.now() >= details.expiresAtUnix
            ? 'expired_unpaid'
            : 'pending',
      amountTry: received !== null ? details.amountTry : '0.00',
      ...(received !== null ? { receivedAtUnix: received } : {}),
    };
  }
  async refund(): Promise<'pending'> {
    return 'pending';
  }
}
