import { useCallback, useEffect, useMemo, useState } from 'react';
import { CreateOrderForm } from './components/CreateOrderForm';
import { OrderDetail } from './components/OrderDetail';
import { OrderList } from './components/OrderList';
import { CONTRACT_ID, EXPLORER } from './lib/config';
import {
  createOrder,
  fetchOrders,
  fetchStages,
  type CreateOrderInput,
  type Order,
  type StageProof,
  type TxResult,
} from './lib/escrow';
import { shortAddress, xlm } from './lib/format';
import { connect, walletState } from './lib/wallet';

interface Toast {
  kind: 'ok' | 'bad';
  text: string;
  hash?: string;
}

export default function App() {
  const [wallet, setWallet] = useState<{ installed: boolean; address: string | null }>({
    installed: true,
    address: null,
  });
  const [orders, setOrders] = useState<Order[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [stages, setStages] = useState<StageProof[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const list = await fetchOrders();
      setOrders(list);
      setSelectedId((current) => {
        if (current !== null && list.some((order) => order.id === current)) return current;
        return list.length > 0 ? list[0].id : null;
      });
    } catch (error) {
      setToast({ kind: 'bad', text: `Could not read the contract: ${(error as Error).message}` });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    walletState().then(setWallet);
    refresh();
    const timer = setInterval(refresh, 20000);
    return () => clearInterval(timer);
  }, [refresh]);

  const selected = useMemo(
    () => orders.find((order) => order.id === selectedId) ?? null,
    [orders, selectedId],
  );

  useEffect(() => {
    if (!selected) {
      setStages([]);
      return;
    }
    let cancelled = false;
    fetchStages(selected.id, selected.stageCount).then((list) => {
      if (!cancelled) setStages(list);
    });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const stats = useMemo(() => {
    const escrowed = orders
      .filter((order) => order.status === 'Funded' || order.status === 'Disputed')
      .reduce((sum, order) => sum + order.deposit, 0n);
    const stagesTotal = orders.reduce((sum, order) => sum + order.stageCount, 0);
    const open = orders.filter(
      (order) => order.status === 'AwaitingDeposit' || order.status === 'Funded' || order.status === 'Disputed',
    ).length;
    return { escrowed, stagesTotal, open };
  }, [orders]);

  const connectWallet = async () => {
    try {
      setWallet({ installed: true, address: await connect() });
    } catch (error) {
      setToast({ kind: 'bad', text: (error as Error).message });
    }
  };

  const run = async (label: string, action: (signer: string) => Promise<TxResult>) => {
    if (!wallet.address) return;
    setBusy(label);
    setToast(null);
    try {
      const result = await action(wallet.address);
      setToast({ kind: 'ok', text: `${label} confirmed`, hash: result.hash });
      await refresh();
    } catch (error) {
      setToast({ kind: 'bad', text: `${label} failed: ${(error as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  const onCreate = async (input: CreateOrderInput) => {
    if (!wallet.address) return;
    setBusy('Open order');
    try {
      const result = await createOrder(wallet.address, input);
      setToast({ kind: 'ok', text: 'Order opened', hash: result.hash });
      setShowCreate(false);
      await refresh();
      const newId = Number(result.retval);
      if (Number.isFinite(newId)) setSelectedId(newId);
    } catch (error) {
      setToast({ kind: 'bad', text: `Could not open the order: ${(error as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="page">
      <header className="topbar">
        <div className="brand">
          <span className="mark" aria-hidden="true" />
          <div>
            <h1>Orbit Escrow</h1>
            <p>Deposits for made-to-order furniture, held until the piece is actually delivered.</p>
          </div>
        </div>
        <div className="topbar-right">
          <span className="network">testnet</span>
          {wallet.address ? (
            <span className="wallet">{shortAddress(wallet.address, 5)}</span>
          ) : wallet.installed ? (
            <button type="button" onClick={connectWallet}>
              Connect Freighter
            </button>
          ) : (
            <a className="link" href="https://freighter.app" target="_blank" rel="noreferrer">
              Install Freighter
            </a>
          )}
        </div>
      </header>

      <section className="stats">
        <div>
          <span className="stat-value">{orders.length}</span>
          <span className="stat-label">orders on contract</span>
        </div>
        <div>
          <span className="stat-value">{xlm(stats.escrowed)}</span>
          <span className="stat-label">held in escrow now</span>
        </div>
        <div>
          <span className="stat-value">{stats.open}</span>
          <span className="stat-label">open orders</span>
        </div>
        <div>
          <span className="stat-value">{stats.stagesTotal}</span>
          <span className="stat-label">stage proofs on chain</span>
        </div>
      </section>

      <main className="layout">
        <div className="column">
          <div className="column-head">
            <h2>Orders</h2>
            <div className="column-actions">
              <button type="button" className="ghost" onClick={() => refresh()} disabled={loading}>
                Refresh
              </button>
              <button
                type="button"
                disabled={!wallet.address}
                title={wallet.address ? '' : 'Connect Freighter to open an order'}
                onClick={() => setShowCreate(true)}
              >
                Open an order
              </button>
            </div>
          </div>
          <OrderList
            orders={orders}
            selectedId={selectedId}
            loading={loading}
            onSelect={setSelectedId}
          />
          <p className="muted small">
            Contract{' '}
            <a className="link mono" href={`${EXPLORER}/contract/${CONTRACT_ID}`} target="_blank" rel="noreferrer">
              {shortAddress(CONTRACT_ID, 6)}
            </a>{' '}
            · every order below is live testnet state.
          </p>
        </div>

        <div className="column">
          {selected ? (
            <OrderDetail
              order={selected}
              stages={stages}
              address={wallet.address}
              busy={busy}
              run={run}
              onError={(text) => setToast({ kind: 'bad', text })}
            />
          ) : (
            <p className="muted">Select an order.</p>
          )}
        </div>
      </main>

      {toast && (
        <div className={`toast toast-${toast.kind}`}>
          <span>{toast.text}</span>
          {toast.hash && (
            <a href={`${EXPLORER}/tx/${toast.hash}`} target="_blank" rel="noreferrer">
              {shortAddress(toast.hash, 6)}
            </a>
          )}
          <button type="button" className="ghost small" onClick={() => setToast(null)}>
            dismiss
          </button>
        </div>
      )}

      {showCreate && wallet.address && (
        <CreateOrderForm
          workshop={wallet.address}
          busy={busy !== null}
          onClose={() => setShowCreate(false)}
          onCreate={onCreate}
        />
      )}
    </div>
  );
}
