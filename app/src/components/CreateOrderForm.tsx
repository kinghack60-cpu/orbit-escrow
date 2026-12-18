import { useState } from 'react';
import { TOKEN_ID } from '../lib/config';
import type { CreateOrderInput } from '../lib/escrow';
import { sha256Hex, shortAddress } from '../lib/format';

interface Props {
  workshop: string;
  busy: boolean;
  onClose: () => void;
  onCreate: (input: CreateOrderInput) => Promise<void>;
}

const STROOPS = 10_000_000;

export function CreateOrderForm({ workshop, busy, onClose, onCreate }: Props) {
  const [customer, setCustomer] = useState('');
  const [arbiter, setArbiter] = useState('');
  const [deposit, setDeposit] = useState('25');
  const [days, setDays] = useState('14');
  const [spec, setSpec] = useState('');
  const [error, setError] = useState<string | null>(null);

  const validAddress = (value: string) => /^G[A-Z0-9]{55}$/.test(value.trim());

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (!validAddress(customer)) return setError('Customer address looks wrong');
    if (!validAddress(arbiter)) return setError('Arbiter address looks wrong');
    if (arbiter.trim() === customer.trim()) return setError('The arbiter must be a third party');

    const depositXlm = Number(deposit);
    if (!Number.isFinite(depositXlm) || depositXlm <= 0) return setError('Deposit must be positive');

    const deadlineDays = Number(days);
    if (!Number.isFinite(deadlineDays) || deadlineDays <= 0) return setError('Deadline must be in the future');

    if (spec.trim().length < 10) return setError('Describe the piece being made');

    const specHashHex = await sha256Hex(new TextEncoder().encode(spec.trim()).buffer as ArrayBuffer);
    const specHash = new Uint8Array(32);
    for (let i = 0; i < 32; i++) specHash[i] = parseInt(specHashHex.slice(i * 2, i * 2 + 2), 16);

    await onCreate({
      workshop,
      customer: customer.trim(),
      arbiter: arbiter.trim(),
      token: TOKEN_ID,
      depositStroops: BigInt(Math.round(depositXlm * STROOPS)),
      deadlineUnix: Math.floor(Date.now() / 1000) + Math.round(deadlineDays * 86400),
      specHash,
    });
  }

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <form className="modal" onClick={(event) => event.stopPropagation()} onSubmit={submit}>
        <h2>Open an order</h2>
        <p className="muted">
          You open it as the workshop ({shortAddress(workshop, 6)}). The customer pays the deposit
          into the contract, not to you.
        </p>

        <label>
          <span>Customer address</span>
          <input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="G..." />
        </label>

        <label>
          <span>Arbiter address (third party who settles disputes)</span>
          <input value={arbiter} onChange={(e) => setArbiter(e.target.value)} placeholder="G..." />
        </label>

        <div className="row">
          <label>
            <span>Deposit (XLM)</span>
            <input value={deposit} onChange={(e) => setDeposit(e.target.value)} inputMode="decimal" />
          </label>
          <label>
            <span>Delivery deadline (days)</span>
            <input value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" />
          </label>
        </div>

        <label>
          <span>What is being made</span>
          <textarea
            value={spec}
            onChange={(e) => setSpec(e.target.value)}
            rows={3}
            placeholder="Reception desk, 3.2m, oak veneer, black steel base"
          />
        </label>

        {error && <p className="error">{error}</p>}

        <div className="modal-actions">
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" disabled={busy}>
            {busy ? 'Opening...' : 'Open order'}
          </button>
        </div>
      </form>
    </div>
  );
}
