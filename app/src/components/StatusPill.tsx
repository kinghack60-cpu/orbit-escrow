import type { Status } from '../lib/escrow';

const LABELS: Record<Status, string> = {
  AwaitingDeposit: 'Awaiting deposit',
  Funded: 'In escrow',
  Disputed: 'Disputed',
  Released: 'Released',
  Refunded: 'Refunded',
};

export function StatusPill({ status }: { status: Status }) {
  return <span className={`pill pill-${status.toLowerCase()}`}>{LABELS[status] ?? status}</span>;
}
