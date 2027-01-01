import { useMemo, useState } from 'react';
import { get, getAll, patch, post } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import { Field, Loading, Modal, PageHead, Pill, Tabs, useAction, useLoad } from '../components/ui';

interface Level {
  id: string;
  quantityOnHand: number;
  quantityReserved: number;
  reorderLevel: number;
  available: number;
  lowStock: boolean;
  location: { id: string; code: string; name: string };
  variant: { id: string; sku: string; name: string; recordedStockQty: number | null; recordedStockAt: string | null; product: { id: string; name: string; listedAvailability: string | null } };
}

type Division = 'water-drinks-wines' | 'retail-general-supplies' | 'pharmacy-laboratory';
/** Only a supplied list or old closing count, with no real count yet. */
const uncounted = (l: Level) => l.quantityOnHand === 0 && (l.variant.recordedStockQty !== null || l.variant.product.listedAvailability !== null);
type Mode = 'receive' | 'count' | 'reorder';

export function StockPage() {
  const [division, setDivision] = useState<Division>('water-drinks-wines');
  const [filter, setFilter] = useState<'all' | 'low' | 'out' | 'uncounted'>('all');
  const [action, setAction] = useState<{ level: Level; mode: Mode } | null>(null);
  const [history, setHistory] = useState<Level | null>(null);
  const levels = useLoad(() => getAll<Level>(`/admin/inventory?division=${division}`), [division]);

  const [alerting, setAlerting] = useState<{ ids: string[]; clear: () => void } | null>(null);
  const rows = useMemo(
    () => levels.data?.filter((l) => (filter === 'low' ? l.lowStock : filter === 'out' ? l.available <= 0 && !uncounted(l) : filter === 'uncounted' ? uncounted(l) : true)),
    [levels.data, filter],
  );
  const columns: Column<Level>[] = [
    { key: 'name', label: 'Product', title: true, value: (l) => l.variant.product.name, cell: (l) => <><strong>{l.variant.product.name}</strong>{uncounted(l) && <div className="muted small">Not counted yet{l.variant.recordedStockQty !== null ? `, list said ${l.variant.recordedStockQty}` : ''}</div>}</> },
    { key: 'size', label: 'Size / pack', value: (l) => `${l.variant.name} ${l.variant.sku}`, cell: (l) => <>{l.variant.name}<div className="muted small mono">{l.variant.sku}</div></> },
    { key: 'location', label: 'Location', value: (l) => l.location.name, cell: (l) => <span className="small">{l.location.name}</span> },
    { key: 'hand', label: 'On hand', num: true, first: 'desc', value: (l) => l.quantityOnHand },
    { key: 'reserved', label: 'Reserved', num: true, first: 'desc', value: (l) => l.quantityReserved },
    { key: 'available', label: 'Available', num: true, value: (l) => l.available, cell: (l) => (l.available <= 0 ? <Pill tone="red">0</Pill> : l.lowStock ? <Pill tone="amber">{l.available}</Pill> : l.available) },
    { key: 'alert', label: 'Alert at', num: true, first: 'desc', value: (l) => l.reorderLevel, cell: (l) => <button className="btn link" onClick={() => setAction({ level: l, mode: 'reorder' })}>{l.reorderLevel}</button> },
  ];

  const outCount = (levels.data ?? []).filter((l) => l.available <= 0 && !uncounted(l)).length;
  const uncountedCount = (levels.data ?? []).filter(uncounted).length;

  return (
    <>
      <PageHead
        title="Stock"
        subtitle="Receive deliveries, correct counts after a stock-take, and set low-stock alerts. Every change is recorded."
      />
      {outCount > 0 && (
        <div className="banner warn">
          {outCount} item{outCount === 1 ? ' is' : 's are'} out of stock and cannot be ordered. Use <strong>Receive</strong> to add opening stock.
        </div>
      )}
      {uncountedCount > 0 && (
        <div className="banner info">
          {uncountedCount} item{uncountedCount === 1 ? ' has' : 's have'} only a supplied list or an old closing count, not a real count. Use <strong>Set count</strong> after checking the shelf.
        </div>
      )}
      <div className="toolbar">
        <Tabs<Division>
          value={division}
          onChange={setDivision}
          options={[{ value: 'water-drinks-wines', label: 'Water, Drinks & Wines' }, { value: 'retail-general-supplies', label: 'Retail & Supplies' }, { value: 'pharmacy-laboratory', label: 'Pharmacy' }]}
        />
        <Tabs<'all' | 'low' | 'out' | 'uncounted'>
          value={filter}
          onChange={setFilter}
          options={[{ value: 'all', label: 'All' }, { value: 'low', label: 'Low stock' }, { value: 'out', label: 'Out of stock' }, { value: 'uncounted', label: 'Not counted' }]}
        />
      </div>
      <DataTable
        scope={division + filter}
        rows={rows}
        loading={levels.loading}
        error={levels.error}
        columns={columns}
        id={(l) => l.id}
        name={(l) => l.variant.product.name}
        noun={['item', 'items']}
        empty="Nothing here."
        initialSort={{ key: 'name', dir: 'asc' }}
        search="Search product or SKU"
        exportName="nimpat-stock"
        pageSize={100}
        actions={(l) => <>
          <button className="btn sm primary" onClick={() => setAction({ level: l, mode: 'receive' })}>Receive</button>
          <button className="btn sm" onClick={() => setAction({ level: l, mode: 'count' })}>Set count</button>
          <button className="btn sm" onClick={() => setHistory(l)}>History</button>
        </>}
        bulk={(ids, _, clear) => <button className="btn sm" onClick={() => setAlerting({ ids, clear })}>Set low-stock alert</button>}
      />
      {alerting && <AlertDialog count={alerting.ids.length} onClose={() => setAlerting(null)} onSave={async (n) => { for (let i = 0; i < alerting.ids.length; i += 8) await Promise.all(alerting.ids.slice(i, i + 8).map((id) => patch(`/admin/inventory/levels/${id}`, { reorderLevel: n }))); alerting.clear(); setAlerting(null); await levels.reload(); }} />}
      {action && <StockDialog {...action} onClose={() => setAction(null)} onDone={() => { setAction(null); void levels.reload(); }} />}
      {history && <StockHistory level={history} onClose={() => setHistory(null)} />}
    </>
  );
}

function AlertDialog({ count, onClose, onSave }: { count: number; onClose: () => void; onSave: (n: number) => Promise<void> }) {
  const { run, busy } = useAction();
  const [qty, setQty] = useState('');
  return (
    <Modal title={`Low-stock alert for ${count} item${count === 1 ? '' : 's'}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !/^\d+$/.test(qty)} onClick={() => void run(() => onSave(Number(qty)), 'Alert level saved')}>Save</button></>}>
      <Field label="Warn me when available stock falls to"><input autoFocus inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></Field>
    </Modal>
  );
}

function StockDialog({ level, mode, onClose, onDone }: { level: Level; mode: Mode; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction();
  const [qty, setQty] = useState(mode === 'count' ? String(level.quantityOnHand) : mode === 'reorder' ? String(level.reorderLevel) : '');
  const [reason, setReason] = useState(mode === 'receive' ? 'Delivery received' : 'Stock-take correction');
  const n = Number(qty);
  const validNumber = qty.trim() !== '' && Number.isInteger(n) && n >= 0;
  const delta = mode === 'receive' ? n : n - level.quantityOnHand;
  const belowReserved = mode === 'count' && n < level.quantityReserved;
  const valid = validNumber && (mode === 'reorder' || (delta !== 0 && reason.trim().length >= 3 && !belowReserved && (mode !== 'receive' || n > 0)));

  const save = () =>
    run(async () => {
      if (mode === 'reorder') {
        await patch(`/admin/inventory/levels/${level.id}`, { reorderLevel: n });
      } else {
        await post('/admin/inventory/adjustments', {
          variantId: level.variant.id,
          locationId: level.location.id,
          delta,
          type: mode === 'receive' ? 'RECEIPT' : 'ADJUSTMENT',
          reason: reason.trim(),
        });
      }
    }, mode === 'reorder' ? 'Alert level saved' : 'Stock updated').then((ok) => ok && onDone());

  const title = { receive: 'Receive stock', count: 'Set stock count', reorder: 'Low-stock alert' }[mode];
  return (
    <Modal
      title={`${title} — ${level.variant.product.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!valid || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
        </>
      }
    >
      <p className="muted" style={{ margin: 0 }}>
        {level.variant.name} · currently {level.quantityOnHand} on hand{level.quantityReserved ? `, ${level.quantityReserved} reserved for unpaid orders` : ''}.
      </p>
      <Field
        label={mode === 'receive' ? 'Quantity received' : mode === 'count' ? 'Counted quantity on hand' : 'Warn me when available stock falls to'}
        hint={mode === 'count' && validNumber && delta !== 0 ? `${delta > 0 ? '+' : ''}${delta} compared with the system` : undefined}
      >
        <input autoFocus inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />
      </Field>
      {belowReserved && <div className="banner error" style={{ margin: 0 }}>Cannot go below the {level.quantityReserved} units already reserved for orders.</div>}
      {mode !== 'reorder' && (
        <Field label="Reason (kept in the stock history)">
          <input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      )}
    </Modal>
  );
}

function StockHistory({ level, onClose }: { level: Level; onClose: () => void }) {
  const list = useLoad(() => get<{ data: any[] }>(`/admin/inventory/movements?variantId=${level.variant.id}&pageSize=100`).then((r) => r.data), [level.variant.id]);
  return (
    <Modal title={`Stock history: ${level.variant.product.name}`} onClose={onClose} wide>
      <Loading error={list.error} loading={list.loading && !list.data} />
      {list.data?.length === 0 && <p className="muted">No stock changes yet.</p>}
      {list.data && list.data.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>When</th><th>Type</th><th className="num">Change</th><th>Reason</th></tr></thead>
            <tbody>
              {list.data.map((m) => (
                <tr key={m.id}>
                  <td className="small">{new Date(m.createdAt).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td className="small">{m.type.toLowerCase().replace(/_/g, ' ')}</td>
                  <td className="num">{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</td>
                  <td className="small">{m.reason ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
