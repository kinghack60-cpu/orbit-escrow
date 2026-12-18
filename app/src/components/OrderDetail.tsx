import { useMemo, useState } from 'react';
import {
  claimRefund,
  confirmDelivery,
  fund,
  postStage,
  raiseDispute,
  resolveDispute,
  type Order,
  type StageProof,
  type TxResult,
} from '../lib/escrow';
import { EXPLORER } from '../lib/config';
import { countdown, dateTime, hexToBytes, sha256Hex, shortAddress, xlm } from '../lib/format';
import { StatusPill } from './StatusPill';

interface Props {
  order: Order;
  stages: StageProof[];
  address: string | null;
  busy: string | null;
  run: (label: string, action: (signer: string) => Promise<TxResult>) => Promise<void>;
  onError: (message: string) => void;
}

export function OrderDetail({ order, stages, address, busy, run, onError }: Props) {
  const [stageFile, setStageFile] = useState<{ name: string; hash: string } | null>(null);
  const [hashing, setHashing] = useState(false);
  const [reason, setReason] = useState('');

  const isWorkshop = address === order.workshop;
  const isCustomer = address === order.customer;
  const isArbiter = address === order.arbiter;
  const deadlinePassed = Math.floor(Date.now() / 1000) > order.deliveryDeadline;
  const disabled = busy !== null;

  const chain = useMemo(() => {
    if (stages.length === 0) return { ok: true, links: 0 };
    const firstOk = stages[0].prevHash === '0'.repeat(64);
    const linksOk = stages.every((stage, i) => i === 0 || stage.prevHash === stages[i - 1].imageHash);
    return { ok: firstOk && linksOk, links: stages.length };
  }, [stages]);

  async function onPickStageFile(file: File | null) {
    if (!file) {
      setStageFile(null);
      return;
    }
    setHashing(true);
    try {
      const hash = await sha256Hex(await file.arrayBuffer());
      setStageFile({ name: file.name, hash });
    } catch {
      onError('Could not hash that file');
    } finally {
      setHashing(false);
    }
  }

  const raiseReason = async () => {
    const bytes = new TextEncoder().encode(reason || 'dispute');
    const hash = await sha256Hex(bytes.buffer as ArrayBuffer);
    await run('Raise dispute', (signer) => raiseDispute(signer, order.id, hexToBytes(hash)));
  };

  return (
    <section className="detail">
      <header className="detail-head">
        <div>
          <h2>Order #{order.id}</h2>
          <p className="muted">opened {dateTime(order.createdAt)}</p>
        </div>
        <div className="detail-head-right">
          <StatusPill status={order.status} />
          <span className="amount">{xlm(order.deposit)}</span>
        </div>
      </header>

      <dl className="parties">
        <div>
          <dt>Workshop</dt>
          <dd title={order.workshop}>{shortAddress(order.workshop, 6)}</dd>
        </div>
        <div>
          <dt>Customer</dt>
          <dd title={order.customer}>{shortAddress(order.customer, 6)}</dd>
        </div>
        <div>
          <dt>Arbiter</dt>
          <dd title={order.arbiter}>{shortAddress(order.arbiter, 6)}</dd>
        </div>
        <div>
          <dt>Delivery deadline</dt>
          <dd>
            {dateTime(order.deliveryDeadline)}
            <span className={deadlinePassed ? 'warn' : 'muted'}> ({countdown(order.deliveryDeadline)})</span>
          </dd>
        </div>
        <div>
          <dt>Spec hash</dt>
          <dd className="mono" title={order.specHash}>
            {order.specHash.slice(0, 16)}...
          </dd>
        </div>
      </dl>

      <h3>Production trail</h3>
      <ol className="timeline">
        <li>
          <span className="dot" />
          <div>
            <strong>Order opened</strong>
            <p className="muted">
              deposit {xlm(order.deposit)} · spec {order.specHash.slice(0, 10)}...
            </p>
          </div>
        </li>
        {order.status !== 'AwaitingDeposit' && (
          <li>
            <span className="dot" />
            <div>
              <strong>Deposit funded into escrow</strong>
              <p className="muted">held by the contract, not by the workshop</p>
            </div>
          </li>
        )}
        {stages.map((stage) => (
          <li key={stage.index}>
            <span className="dot" />
            <div>
              <strong>Stage {stage.index + 1} proof</strong>
              <p className="mono muted">
                {stage.imageHash.slice(0, 20)}... chained to {stage.prevHash.slice(0, 10)}...
              </p>
              <p className="muted">{dateTime(stage.postedAt)}</p>
            </div>
          </li>
        ))}
        {order.disputeHash !== '0'.repeat(64) && (
          <li>
            <span className="dot dot-warn" />
            <div>
              <strong>Dispute raised</strong>
              <p className="muted mono">reason {order.disputeHash.slice(0, 20)}...</p>
            </div>
          </li>
        )}
        {order.status === 'Released' && (
          <li>
            <span className="dot dot-done" />
            <div>
              <strong>Delivered, deposit released to the workshop</strong>
            </div>
          </li>
        )}
        {order.status === 'Refunded' && (
          <li>
            <span className="dot dot-done" />
            <div>
              <strong>Deposit returned to the customer</strong>
            </div>
          </li>
        )}
      </ol>

      <p className={`chain ${chain.ok ? 'ok' : 'bad'}`}>
        {chain.links === 0
          ? 'No stage proofs yet'
          : chain.ok
            ? `Hash chain verified: ${chain.links} stage proof${chain.links === 1 ? '' : 's'} linked end to end`
            : 'Hash chain broken: a stage proof does not match the one before it'}
      </p>

      <h3>Actions</h3>
      {!address && <p className="muted">Connect Freighter to act on this order.</p>}

      {address && (
        <div className="actions">
          {order.status === 'AwaitingDeposit' && isCustomer && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => run('Fund deposit', (signer) => fund(signer, order.id))}
            >
              Pay {xlm(order.deposit)} into escrow
            </button>
          )}

          {(order.status === 'Funded' || order.status === 'Disputed') && isWorkshop && (
            <div className="stage-form">
              <label>
                <span>Stage photo (hashed in your browser, only the hash goes on chain)</span>
                <input
                  type="file"
                  accept="image/*"
                  disabled={disabled || hashing}
                  onChange={(event) => onPickStageFile(event.target.files?.[0] ?? null)}
                />
              </label>
              {hashing && <p className="muted">Hashing...</p>}
              {stageFile && (
                <>
                  <p className="mono muted">
                    {stageFile.name} · sha256 {stageFile.hash}
                  </p>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      run('Post stage proof', (signer) =>
                        postStage(signer, order.id, hexToBytes(stageFile.hash)),
                      )
                    }
                  >
                    Post stage proof
                  </button>
                </>
              )}
            </div>
          )}

          {order.status === 'Funded' && isCustomer && (
            <>
              <button
                type="button"
                disabled={disabled || order.stageCount === 0}
                title={order.stageCount === 0 ? 'The workshop has not posted a stage proof yet' : ''}
                onClick={() => run('Confirm delivery', (signer) => confirmDelivery(signer, order.id))}
              >
                Confirm delivery and release
              </button>
              {deadlinePassed && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => run('Claim refund', (signer) => claimRefund(signer, order.id))}
                >
                  Deadline passed: reclaim deposit
                </button>
              )}
            </>
          )}

          {order.status === 'Funded' && (isCustomer || isWorkshop) && (
            <div className="stage-form">
              <label>
                <span>Dispute reason (stored as a hash)</span>
                <input
                  type="text"
                  value={reason}
                  placeholder="e.g. wrong veneer colour"
                  disabled={disabled}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              <button type="button" className="ghost" disabled={disabled} onClick={raiseReason}>
                Raise dispute
              </button>
            </div>
          )}

          {order.status === 'Disputed' && isArbiter && (
            <>
              <button
                type="button"
                disabled={disabled}
                onClick={() => run('Release to workshop', (signer) => resolveDispute(signer, order.id, true))}
              >
                Release to workshop
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => run('Refund customer', (signer) => resolveDispute(signer, order.id, false))}
              >
                Refund customer
              </button>
            </>
          )}

          <a
            className="link"
            href={`${EXPLORER}/contract/${order.token}`}
            target="_blank"
            rel="noreferrer"
          >
            Deposit asset {shortAddress(order.token)}
          </a>
        </div>
      )}
    </section>
  );
}
