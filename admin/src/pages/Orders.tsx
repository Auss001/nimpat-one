import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAccess } from '../access';
import { api, contactEmail, contactPhone, downloadFile, get, patch, post } from '../api';
import { DataTable, type Column, useServerList } from '../components/DataTable';
import { useTrash } from '../components/trash';
import { Field, Loading, Modal, MoneyInput, PageHead, StatusPill, Tabs, useAction, useConfirm, useLoad, when } from '../components/ui';
import { formatNaira } from '../money';

interface OrderRow {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  paymentOption: string;
  outstandingMinor: number;
  fulfilmentType: string;
  totalMinor: number;
  createdAt: string;
  user: { email: string; phone: string | null };
  delivery: { status: string } | null;
  _count: { items: number };
}

const NEXT: Record<string, { to: string; label: string; danger?: boolean }[]> = {
  PENDING: [{ to: 'CANCELLED', label: 'Cancel order', danger: true }],
  ACCEPTED: [{ to: 'PROCESSING', label: 'Start processing' }, { to: 'READY', label: 'Mark ready' }, { to: 'CANCELLED', label: 'Cancel & restock', danger: true }],
  PROCESSING: [{ to: 'READY', label: 'Mark ready' }, { to: 'OUT_FOR_DELIVERY', label: 'Out for delivery' }, { to: 'DELIVERED', label: 'Mark delivered / collected' }, { to: 'CANCELLED', label: 'Cancel & restock', danger: true }],
  READY: [{ to: 'OUT_FOR_DELIVERY', label: 'Out for delivery' }, { to: 'DELIVERED', label: 'Mark delivered / collected' }, { to: 'CANCELLED', label: 'Cancel & restock', danger: true }],
  OUT_FOR_DELIVERY: [{ to: 'DELIVERED', label: 'Mark delivered' }],
  DELIVERED: [{ to: 'COMPLETED', label: 'Complete' }],
};

type Filter = '' | 'ACCEPTED' | 'PROCESSING' | 'READY' | 'PENDING' | 'DELIVERED' | 'CANCELLED' | 'EXPIRED';
const SHOPS = [{ value: '', label: 'All shops' }, { value: 'water-drinks-wines', label: 'Water, drinks & wines' }, { value: 'retail-general-supplies', label: 'Retail & supplies' }, { value: 'pharmacy-laboratory', label: 'Pharmacy' }];
const PAGE = 50;

const COLUMNS: Column<OrderRow>[] = [
  { key: 'number', label: 'Order', value: (o) => o.orderNumber, title: true, cell: (o) => <strong className="mono">{o.orderNumber}</strong> },
  { key: 'customer', label: 'Customer', value: (o) => contactEmail(o.user), cell: (o) => <>{contactEmail(o.user)}<div className="muted small">{contactPhone(o.user)}</div></> },
  { key: 'placed', label: 'Placed', first: 'desc', value: (o) => o.createdAt, cell: (o) => <span className="small">{when(o.createdAt)}</span> },
  { key: 'items', label: 'Items', num: true, first: 'desc', value: (o) => o._count.items },
  { key: 'fulfilment', label: 'Delivery', value: (o) => o.fulfilmentType, cell: (o) => <span className="small">{o.fulfilmentType === 'DELIVERY' ? `Delivery${o.delivery ? ` (${o.delivery.status.toLowerCase()})` : ''}` : 'Pickup'}</span> },
  { key: 'total', label: 'Total', num: true, money: true, first: 'desc', value: (o) => o.totalMinor, cell: (o) => <>{formatNaira(o.totalMinor)}{o.outstandingMinor > 0 && o.outstandingMinor !== o.totalMinor && <div className="muted small">{formatNaira(o.outstandingMinor)} left</div>}</> },
  { key: 'status', label: 'Status', value: (o) => o.status, cell: (o) => <StatusPill status={o.status} /> },
  { key: 'payment', label: 'Payment', value: (o) => o.paymentStatus, cell: (o) => <><StatusPill status={o.paymentStatus} /><div className="muted small">{o.paymentOption.replace(/_/g, ' ').toLowerCase()}</div></> },
];

export function OrdersPage() {
  const [params] = useSearchParams();
  const { can } = useAccess();
  const [status, setStatus] = useState<Filter>((params.get('status') as Filter) ?? '');
  const [division, setDivision] = useState('');
  const list = useServerList({ key: 'placed', dir: 'desc' }, params.get('q') ?? '');
  const filters = `${division ? `&division=${division}` : ''}${status ? `&status=${status}` : ''}`;
  const orders = useLoad(() => get<{ data: OrderRow[]; meta: { total: number; totalPages: number } }>(`/admin/orders?pageSize=${PAGE}&${list.query}${filters}`), [list.query, filters]);
  const [open, setOpen] = useState<string | null>(params.get('open'));
  useEffect(() => { if (params.get('open')) setOpen(params.get('open')); }, [params]);
  const trash = useTrash('order', orders.reload);
  const filter = { ...(division ? { division } : {}), ...(status ? { status } : {}), ...(list.q ? { q: list.q } : {}) };

  return (
    <>
      <PageHead title="Orders" subtitle="An order counts as paid only when Paystack or finance has confirmed the money." />
      <div className="toolbar">
        <Tabs<Filter>
          value={status}
          onChange={(v) => { setStatus(v); list.setPage(1); }}
          options={[{ value: '', label: 'All' }, { value: 'ACCEPTED', label: 'To prepare' }, { value: 'PROCESSING', label: 'Processing' }, { value: 'READY', label: 'Ready' }, { value: 'PENDING', label: 'Awaiting payment' }, { value: 'DELIVERED', label: 'Delivered' }, { value: 'CANCELLED', label: 'Cancelled' }, { value: 'EXPIRED', label: 'Expired' }]}
        />
      </div>
      <DataTable
        scope={filters}
        rows={orders.data?.data}
        loading={orders.loading}
        error={orders.error}
        columns={COLUMNS}
        id={(o) => o.id}
        name={(o) => o.orderNumber}
        noun={['order', 'orders']}
        empty="No orders here."
        search="Search order number or customer"
        filters={<select aria-label="Shop" value={division} onChange={(e) => { setDivision(e.target.value); list.setPage(1); }}>{SHOPS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}
        server={list.bind(orders.data?.meta, PAGE)}
        exportName="nimpat-orders"
        onExport={() => downloadFile(`/admin/orders/export?${new URLSearchParams(filter)}`, `nimpat-orders-${new Date().toISOString().slice(0, 10)}.csv`)}
        actions={(o) => <button className="btn sm" onClick={() => setOpen(o.id)}>Open</button>}
        onDelete={can({ any: ['orders:manage'] }) ? (ids, what, all) => trash(ids, what, all ? () => post('/admin/orders/bulk-delete', { allMatching: true, filter }) : undefined) : undefined}
      />
      {open && <OrderDetail id={open} onClose={() => setOpen(null)} onChanged={() => void orders.reload()} />}
    </>
  );
}

function OrderDetail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const order = useLoad(() => get<any>(`/admin/orders/${id}`), [id]);
  const { run, busy } = useAction();
  const { ask, dialog } = useConfirm();
  const [collecting, setCollecting] = useState(false);
  const o = order.data;
  const move = (to: string, label: string) =>
    run(async () => {
      await patch(`/admin/orders/${id}/status`, { status: to });
      await order.reload();
      onChanged();
    }, `Order updated: ${label.toLowerCase()}`);

  return (
    <Modal title={o ? `Order ${o.orderNumber}` : 'Order'} onClose={onClose} wide
      footer={o && [
        o.outstandingMinor > 0 && o.fulfilmentType === 'DELIVERY' && o.paymentOption === 'PAY_ON_DELIVERY' && !['CANCELLED', 'EXPIRED'].includes(o.status)
          ? <button key="collect" className="btn" onClick={() => setCollecting(true)}>Record collection</button>
          : null,
        ...(NEXT[o.status] ?? []).map((a) => (
        <button key={a.to} className={`btn ${a.danger ? 'danger' : 'primary'}`} disabled={busy}
          onClick={() => (a.danger ? ask(`${a.label}? The customer will be notified.`, () => void move(a.to, a.label), a.label) : void move(a.to, a.label))}>{a.label}</button>
      ))]}>
      {dialog}
      {collecting && o && <CollectionForm order={o} onClose={() => setCollecting(false)} onDone={() => { setCollecting(false); void order.reload(); onChanged(); }} />}
      <Loading error={order.error} loading={order.loading && !o} />
      {o && (
        <>
          <div className="toolbar" style={{ margin: 0 }}>
            <StatusPill status={o.status} />
            <StatusPill status={o.paymentStatus} />
            <span className="muted small">{contactEmail(o.user)} · {contactPhone(o.user) ?? 'no phone'} · {o.fulfilmentType.toLowerCase()}</span>
          </div>
          {o.deliveryAddress && (
            <div className="card card-pad small">
              <strong>Deliver to:</strong> {o.deliveryAddress.recipientName}, {o.deliveryAddress.phone} — {o.deliveryAddress.line1}
              {o.deliveryAddress.line2 ? `, ${o.deliveryAddress.line2}` : ''}, {o.deliveryAddress.city}, {o.deliveryAddress.state}
              {o.deliveryAddress.landmark ? ` (near ${o.deliveryAddress.landmark})` : ''}
            </div>
          )}
          <table>
            <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Total</th></tr></thead>
            <tbody>
              {o.items.map((i: any) => (
                <tr key={i.id}><td>{i.productName}<div className="muted small">{i.variantName} · {i.sku}</div></td><td className="num">{i.quantity}</td><td className="num">{formatNaira(i.unitPriceMinor)}</td><td className="num">{formatNaira(i.lineTotalMinor)}</td></tr>
              ))}
              {Number(o.taxMinor) > 0 && <tr><td colSpan={3} className="num muted">VAT</td><td className="num">{formatNaira(o.taxMinor)}</td></tr>}
              <tr><td colSpan={3} className="num muted">Delivery</td><td className="num">{formatNaira(o.deliveryFeeMinor)}</td></tr>
              <tr><td colSpan={3} className="num"><strong>Total</strong></td><td className="num"><strong>{formatNaira(o.totalMinor)}</strong></td></tr>
              <tr><td colSpan={3} className="num muted">Paid (verified)</td><td className="num">{formatNaira(o.amountPaidMinor)}</td></tr>
              <tr><td colSpan={3} className="num muted">Outstanding</td><td className="num">{formatNaira(o.outstandingMinor)}</td></tr>
            </tbody>
          </table>
          {o.customerNote && <div className="banner info" style={{ margin: 0 }}><strong>Customer note:</strong> {o.customerNote}</div>}
          <div>
            <h3 style={{ marginBottom: 6 }}>History</h3>
            {o.statusHistory.map((h: any, i: number) => (
              <div key={i} className="small"><span className="muted">{new Date(h.createdAt).toLocaleString('en-NG')}</span> — {h.toStatus.replace(/_/g, ' ').toLowerCase()}{h.note ? ` · ${h.note}` : ''}</div>
            ))}
          </div>
          {o.payments.length > 0 && (
            <div className="small muted">Payments: {o.payments.map((p: any) => `${p.reference} (${p.status.toLowerCase()}${p.refundStatus !== 'NONE' ? `, refund ${p.refundStatus.toLowerCase()}` : ''})`).join(', ')}</div>
          )}
        </>
      )}
    </Modal>
  );
}

/** Delivery officer records money collected; finance verifies it later. */
function CollectionForm({ order, onClose, onDone }: { order: any; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction();
  const [method, setMethod] = useState('CASH');
  const [amount, setAmount] = useState<number | null>(order.outstandingMinor);
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  // One key per opened form, so a retried save cannot record the money twice.
  const [key] = useState(() => crypto.randomUUID());
  const valid = amount !== null && amount > 0;
  const save = () =>
    run(() => api('/admin/collections', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: { purpose: 'ORDER', payableId: order.id, method, point: 'DELIVERY', amountMinor: amount, ...(reference.trim() ? { collectionReference: reference.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) },
    }), 'Collection recorded. It now waits for finance.').then((ok) => ok && onDone());
  return (
    <Modal title={`Record collection for ${order.orderNumber}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!valid || busy} onClick={() => void save()}>Record collection</button></>}>
      <p className="muted" style={{ margin: 0 }}>This creates a receipt under your name. The order shows as paid only after finance verifies the money.</p>
      <div className="form-grid">
        <Field label="Method"><select value={method} onChange={(e) => setMethod(e.target.value)}><option value="CASH">Cash</option><option value="BANK_TRANSFER">Bank transfer</option></select></Field>
        <Field label="Amount collected (₦)"><MoneyInput value={amount} onChange={setAmount} /></Field>
        <Field label="Transfer reference (optional)" full><input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
        <Field label="Note (optional)" full><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
