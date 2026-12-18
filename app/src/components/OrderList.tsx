import type { Order } from '../lib/escrow';
import { countdown, shortAddress, xlm } from '../lib/format';
import { StatusPill } from './StatusPill';

interface Props {
  orders: Order[];
  selectedId: number | null;
  loading: boolean;
  onSelect: (id: number) => void;
}

export function OrderList({ orders, selectedId, loading, onSelect }: Props) {
  if (loading && orders.length === 0) {
    return <p className="muted">Reading orders from testnet...</p>;
  }

  if (orders.length === 0) {
    return (
      <div className="empty">
        <p>No orders on this contract yet.</p>
        <p className="muted">
          Open one with the button above, or run <code>npm run demo</code> to fill the contract with
          real orders.
        </p>
      </div>
    );
  }

  return (
    <ul className="order-list">
      {orders.map((order) => (
        <li key={order.id}>
          <button
            type="button"
            className={`order-card ${selectedId === order.id ? 'is-selected' : ''}`}
            onClick={() => onSelect(order.id)}
          >
            <div className="order-card-top">
              <span className="order-id">#{order.id}</span>
              <StatusPill status={order.status} />
            </div>
            <div className="order-amount">{xlm(order.deposit)}</div>
            <div className="order-meta">
              <span>customer {shortAddress(order.customer)}</span>
              <span>
                {order.status === 'Released' || order.status === 'Refunded'
                  ? 'closed'
                  : `deadline in ${countdown(order.deliveryDeadline)}`}
              </span>
            </div>
            <div className="order-meta">
              <span>
                {order.stageCount} stage proof{order.stageCount === 1 ? '' : 's'}
              </span>
              <span>{new Date(order.createdAt * 1000).toLocaleDateString()}</span>
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}
