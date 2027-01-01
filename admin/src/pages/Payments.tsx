import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { contactEmail, contactPhone, get, getAll, openProtectedFile, post } from '../api';
import { DataTable, type Column, saveCsv, useServerList } from '../components/DataTable';
import { day, Field, Loading, Modal, MoneyInput, PageHead, Pill, StatusPill, Tabs, useAction, useLoad, useToast, when } from '../components/ui';
import { formatNaira } from '../money';

type Queue = 'online' | 'transfers' | 'collections' | 'pod' | 'balances' | 'disputes' | 'reconcile' | 'history' | 'staff' | 'all';

const QUEUES: { value: Queue; label: string }[] = [
  { value: 'online', label: 'Paid online' },
  { value: 'transfers', label: 'Bank transfers' },
  { value: 'collections', label: 'Collections' },
  { value: 'pod', label: 'Pay on delivery' },
  { value: 'balances', label: 'Deposits & balances' },
  { value: 'disputes', label: 'Disputes' },
  { value: 'reconcile', label: 'To reconcile' },
  { value: 'history', label: 'Reconciled' },
  { value: 'staff', label: 'Staff accountability' },
  { value: 'all', label: 'All payments' },
];

const QUEUE_FILTER: Partial<Record<Queue, string>> = {
  transfers: 'method=BANK_TRANSFER&collectionPoint=BANK&status=AWAITING_VERIFICATION',
  online: 'method=PAYSTACK&status=SUCCESS',
  collections: 'status=AWAITING_VERIFICATION',
  disputes: 'reconciliationStatus=DISPUTED',
  reconcile: 'reconciliationStatus=COLLECTION_VERIFIED',
  history: 'reconciliationStatus=RECONCILED',
  all: '',
};

const DIVISIONS: [string, string][] = [
  ['', 'All departments'],
  ['water-drinks-wines', 'Water, Drinks & Wines'],
  ['luxury-apartments', 'Luxury Apartments'],
  ['automobiles', 'Automobiles'],
  ['spa-wellness', 'Spa & Wellness'],
  ['transport-logistics', 'Transport & Logistics'],
  ['retail-general-supplies', 'Retail & Supplies'],
  ['media-events-rentals', 'Media, Events & Rentals'],
  ['real-estate-interior-design', 'Real Estate & Interior'],
  ['entertainment', 'Entertainment'],
];

const words = (s?: string | null) => (s ?? '').replace(/_/g, ' ').toLowerCase();

const payableLabel = (p: any) =>
  p.order?.orderNumber ?? p.reservation?.reservationNumber ?? p.serviceBooking?.bookingNumber ?? p.spaAppointment?.appointmentNumber ?? words(p.purpose);

const PAGE = 50;
const person = (u: any) => (u?.staffProfile ? `${u.staffProfile.firstName} ${u.staffProfile.lastName}` : u?.email ?? '');
const COLUMNS: Column<any>[] = [
  { key: 'reference', label: 'Reference', title: true, sortable: false, value: (p) => p.reference, cell: (p) => <strong className="mono">{p.reference}</strong> },
  { key: 'date', label: 'Date', first: 'desc', value: (p) => p.createdAt, cell: (p) => <span className="small">{when(p.createdAt)}</span> },
  { key: 'for', label: 'For', sortable: false, value: payableLabel, cell: (p) => <span className="small">{payableLabel(p)}<div className="muted">{p.division?.name?.replace(/^Nimpat /, '')}</div></span> },
  { key: 'customer', label: 'Customer', value: (p) => contactEmail(p.user), cell: (p) => <span className="small">{contactEmail(p.user)}</span> },
  { key: 'method', label: 'Method', value: (p) => words(p.method), cell: (p) => <span className="small">{words(p.method)}{p.method !== 'PAYSTACK' && <div className="muted">{p.serviceLocation?.name ?? words(p.collectionPoint)}{p.reportedBy?.staffProfile ? `, by ${person(p.reportedBy)}` : ''}</div>}</span> },
  { key: 'amount', label: 'Amount', num: true, money: true, first: 'desc', value: (p) => p.amountMinor, cell: (p) => <><strong>{formatNaira(p.amountMinor)}</strong>{p.claimedAmountMinor != null && p.claimedAmountMinor !== p.amountMinor && <div className="muted small">said {formatNaira(p.claimedAmountMinor)}</div>}</> },
  { key: 'status', label: 'Status', value: (p) => p.status, cell: (p) => <><StatusPill status={p.status} />{p.reconciliationStatus && !['NOT_REQUIRED', 'UNRECONCILED', 'PENDING'].includes(p.reconciliationStatus) && <div className="muted small">{words(p.reconciliationStatus)}</div>}</> },
];

export function PaymentsPage() {
  const [params] = useSearchParams();
  const startQueue = (params.get('queue') as Queue) ?? (params.get('q') ? 'all' : 'online');
  const [queue, setQueue] = useState<Queue>(startQueue);
  const list = useServerList({ key: 'date', dir: 'desc' }, params.get('q') ?? '');
  const [division, setDivision] = useState('');
  const [method, setMethod] = useState('');
  const [status, setStatus] = useState('');
  const [locationId, setLocationId] = useState('');
  const [staffId, setStaffId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const usesPayments = queue in QUEUE_FILTER;
  // "Collections" means money staff reported, not customer transfers; that short list is sorted in the browser.
  const collections = queue === 'collections';
  const filters = [
    QUEUE_FILTER[queue],
    division && `division=${division}`,
    queue !== 'online' && method && `method=${method}`,
    queue === 'all' && status && `status=${status}`,
    locationId && `serviceLocationId=${locationId}`,
    staffId && `reportedById=${staffId}`,
    from && `from=${from}T00:00:00.000Z`,
    to && `to=${to}T23:59:59.999Z`,
  ].filter(Boolean).join('&');

  const payments = useLoad(async (): Promise<{ data: any[]; meta?: { total: number; totalPages: number } } | null> => {
    if (!usesPayments) return null;
    if (collections) return { data: (await getAll(`/admin/payments?${filters}`)).filter((p: any) => p.collectionPoint === 'DELIVERY' || p.collectionPoint === 'SERVICE_LOCATION') };
    return get(`/admin/payments?pageSize=${PAGE}&${list.query}&${filters}`);
  }, [filters, queue, collections ? '' : list.query]);
  const locations = useLoad(() => get<any[]>('/admin/payment-settings/service-locations').catch(() => []));
  const staffReport = useLoad(() => get<any[]>(`/admin/finance/collections-by-staff${division ? `?division=${division}` : ''}`).catch(() => []), [division]);
  const change = <V,>(set: (v: V) => void) => (v: V) => { set(v); list.setPage(1); };
  const exportAll = async () => {
    const all = await getAll<any>(`/admin/payments?${filters}${list.q ? `&q=${encodeURIComponent(list.q)}` : ''}`);
    saveCsv('nimpat-payments', COLUMNS.map((c) => (c.money ? `${c.label} (naira)` : c.label)), all.map((p) => COLUMNS.map((c) => { const v = c.value!(p); return c.money && typeof v === 'number' ? v / 100 : v; })));
  };

  return (
    <>
      <PageHead title="Payments" subtitle="Online payments are confirmed by Paystack. Transfers and cash count only after finance confirms them." />
      <div className="toolbar"><Tabs value={queue} onChange={change(setQueue)} options={QUEUES} /></div>
      <div className="toolbar">
        <select aria-label="Department" value={division} onChange={(e) => change(setDivision)(e.target.value)}>
          {DIVISIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        {usesPayments && (
          <>
            {!['online', 'transfers'].includes(queue) && <select aria-label="Payment method" value={method} onChange={(e) => change(setMethod)(e.target.value)}>
              <option value="">All methods</option>
              <option value="PAYSTACK">Paystack</option><option value="BANK_TRANSFER">Bank transfer</option><option value="CASH">Cash</option><option value="CARD_TERMINAL">Card terminal</option>
            </select>}
            {queue === 'all' && (
              <select aria-label="Status" value={status} onChange={(e) => change(setStatus)(e.target.value)}>
                <option value="">All statuses</option>
                {['PENDING', 'AWAITING_VERIFICATION', 'SUCCESS', 'FAILED', 'REJECTED', 'REVERSED', 'ABANDONED'].map((s) => <option key={s} value={s}>{words(s)}</option>)}
              </select>
            )}
            {queue !== 'online' && !!locations.data?.length && <select aria-label="Location" value={locationId} onChange={(e) => change(setLocationId)(e.target.value)}>
              <option value="">All locations</option>
              {locations.data.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>}
            {queue !== 'online' && !!staffReport.data?.length && <select aria-label="Staff member" value={staffId} onChange={(e) => change(setStaffId)(e.target.value)}>
              <option value="">All staff</option>
              {staffReport.data.map((s) => <option key={s.staff.id} value={s.staff.id}>{person(s.staff)}</option>)}
            </select>}
            <label className="date-range">From <input type="date" value={from} onChange={(e) => change(setFrom)(e.target.value)} /></label>
            <label className="date-range">to <input type="date" value={to} onChange={(e) => change(setTo)(e.target.value)} /></label>
          </>
        )}
      </div>

      {usesPayments && (
        <DataTable
          key={collections ? 'collections' : 'server'}
          scope={filters}
          rows={payments.data?.data}
          loading={payments.loading}
          error={payments.error}
          columns={COLUMNS}
          id={(p) => p.id}
          name={(p) => p.reference}
          noun={['payment', 'payments']}
          empty="Nothing here."
          search="Search reference, customer or number"
          initialSort={{ key: 'date', dir: 'desc' }}
          server={collections ? undefined : list.bind(payments.data?.meta, PAGE)}
          exportName="nimpat-payments"
          onExport={collections ? undefined : exportAll}
          actions={(p) => <button className="btn sm" onClick={() => setOpen(p.id)}>Open</button>}
        />
      )}

      {queue === 'pod' && <PodOrders division={division} />}
      {queue === 'balances' && <Balances division={division} />}
      {queue === 'staff' && <DataTable rows={staffReport.data} loading={staffReport.loading} error={staffReport.error} columns={STAFF} id={(r) => r.staff.id} name={(r) => person(r.staff)} noun={['person', 'people']} empty="No staff collections yet." initialSort={{ key: 'reported', dir: 'desc' }} search="Search staff" exportName="nimpat-staff-collections" />}
      {open && <PaymentDetail id={open} onClose={() => setOpen(null)} onChanged={() => void payments.reload()} />}
    </>
  );
}

const money = (key: string, label: string, value: (r: any) => number | null): Column<any> => ({ key, label, num: true, money: true, first: 'desc', value, cell: (r) => formatNaira(value(r)) });
const POD: Column<any>[] = [
  { key: 'order', label: 'Order', title: true, value: (o) => o.orderNumber, cell: (o) => <strong className="mono">{o.orderNumber}</strong> },
  { key: 'customer', label: 'Customer', value: (o) => contactEmail(o.user) },
  { key: 'placed', label: 'Placed', first: 'desc', value: (o) => o.createdAt, cell: (o) => <span className="small">{when(o.createdAt)}</span> },
  { key: 'delivery', label: 'Delivery', value: (o) => words(o.delivery?.status) },
  { key: 'status', label: 'Order', value: (o) => o.status, cell: (o) => <StatusPill status={o.status} /> },
  { key: 'payment', label: 'Payment', value: (o) => o.paymentStatus, cell: (o) => <StatusPill status={o.paymentStatus} /> },
  money('total', 'Total', (o) => o.totalMinor),
  money('left', 'Outstanding', (o) => o.outstandingMinor),
];
function PodOrders({ division }: { division: string }) {
  const orders = useLoad(() => getAll(`/admin/orders?paymentOption=PAY_ON_DELIVERY${division ? `&division=${division}` : ''}`), [division]);
  return <DataTable rows={orders.data} loading={orders.loading} error={orders.error} columns={POD} id={(o) => o.id} name={(o) => o.orderNumber} noun={['order', 'orders']} empty="No pay-on-delivery orders yet." initialSort={{ key: 'placed', dir: 'desc' }} search="Search order or customer" exportName="nimpat-pay-on-delivery" />;
}

const BALANCES: Column<any>[] = [
  { key: 'item', label: 'Item', title: true, value: (r) => r.label, cell: (r) => <strong className="mono">{r.label}</strong> },
  { key: 'date', label: 'Date', first: 'desc', value: (r) => r.date, cell: (r) => <span className="small">{r.date ? day(r.date) : '—'}</span> },
  { key: 'type', label: 'Type', value: (r) => words(r.purpose), cell: (r) => <span className="small">{words(r.purpose)}{r.paymentOption ? <div className="muted">{words(r.paymentOption)}</div> : null}</span> },
  { key: 'customer', label: 'Customer', value: (r) => r.customer },
  { key: 'status', label: 'Status', value: (r) => r.status, cell: (r) => <StatusPill status={r.status} /> },
  money('due', 'Total due', (r) => r.totalDueMinor),
  money('deposit', 'Deposit', (r) => r.depositRequiredMinor || null),
  money('paid', 'Paid', (r) => r.paidMinor),
  money('left', 'Outstanding', (r) => r.outstandingMinor),
];
function Balances({ division }: { division: string }) {
  const rows = useLoad(() => get<any[]>(`/admin/finance/outstanding${division ? `?division=${division}` : ''}`), [division]);
  return <DataTable rows={rows.data} loading={rows.loading} error={rows.error} columns={BALANCES} id={(r) => r.id} name={(r) => r.label} noun={['balance', 'balances']} empty="No outstanding balances." initialSort={{ key: 'left', dir: 'desc' }} search="Search item or customer" exportName="nimpat-balances" />;
}

const STAFF: Column<any>[] = [
  { key: 'name', label: 'Staff member', title: true, value: (r) => person(r.staff), cell: (r) => <><strong>{person(r.staff)}</strong><div className="muted small">{r.staff.staffProfile?.employeeNumber}</div></> },
  { key: 'collections', label: 'Collections', num: true, first: 'desc', value: (r) => r.collections },
  money('reported', 'Reported', (r) => r.reportedMinor),
  money('awaiting', 'Awaiting', (r) => r.awaitingVerificationMinor),
  money('verified', 'Verified', (r) => r.verifiedMinor),
  money('rejected', 'Rejected', (r) => r.rejectedMinor),
  money('short', 'Shortfall', (r) => r.shortfallMinor || null),
];

type Action = 'confirm' | 'reject' | 'dispute' | 'resolve' | 'reverse' | 'reconcile' | 'refund' | null;

function PaymentDetail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const payment = useLoad(() => get<any>(`/admin/payments/${id}`), [id]);
  const [action, setAction] = useState<Action>(null);
  const toast = useToast();
  const p = payment.data;
  const manual = p && p.method !== 'PAYSTACK';
  const verifiable = p && (p.status === 'PENDING' || p.status === 'AWAITING_VERIFICATION');

  return (
    <Modal
      title={p ? `Payment ${p.reference}` : 'Payment'}
      onClose={onClose}
      wide
      footer={p && (
        <>
          {manual && verifiable && <button className="btn primary" onClick={() => setAction('confirm')}>Confirm funds received</button>}
          {manual && verifiable && <button className="btn danger" onClick={() => setAction('reject')}>Reject</button>}
          {manual && (verifiable || p.status === 'SUCCESS') && p.reconciliationStatus !== 'DISPUTED' && p.reconciliationStatus !== 'RECONCILED' && <button className="btn" onClick={() => setAction('dispute')}>Dispute</button>}
          {p.status === 'SUCCESS' && p.reconciliationStatus === 'DISPUTED' && <button className="btn" onClick={() => setAction('resolve')}>Resolve dispute</button>}
          {p.status === 'SUCCESS' && p.reconciliationStatus === 'COLLECTION_VERIFIED' && <button className="btn primary" onClick={() => setAction('reconcile')}>Reconcile</button>}
          {manual && p.status === 'SUCCESS' && p.reconciliationStatus !== 'RECONCILED' && <button className="btn danger" onClick={() => setAction('reverse')}>Reverse</button>}
          {!manual && p.status === 'SUCCESS' && <button className="btn danger" onClick={() => setAction('refund')}>Refund</button>}
        </>
      )}
    >
      <Loading error={payment.error} loading={payment.loading && !p} />
      {p && (
        <>
          <div className="toolbar" style={{ margin: 0 }}>
            <StatusPill status={p.status} />
            <Pill tone={p.reconciliationStatus === 'DISPUTED' ? 'red' : undefined}>{words(p.reconciliationStatus)}</Pill>
            <span className="muted small">{words(p.purpose)} · {words(p.method)} · {words(p.collectionPoint)}</span>
          </div>
          <div className="form-grid small">
            <div><span className="muted">Amount</span><br /><strong>{formatNaira(p.amountMinor)}</strong></div>
            <div><span className="muted">Claimed by payer / collector</span><br />{p.claimedAmountMinor != null ? formatNaira(p.claimedAmountMinor) : '—'}</div>
            <div><span className="muted">Customer</span><br />{contactEmail(p.user)}{contactPhone(p.user) ? ` · ${contactPhone(p.user)}` : ''}</div>
            <div><span className="muted">Payer name</span><br />{p.payerName ?? '—'}</div>
            <div><span className="muted">Payer's reference</span><br />{p.customerReference ?? '—'}</div>
            <div><span className="muted">Receipt</span><br />{p.receiptNumber ?? '—'}</div>
            <div><span className="muted">Reported by</span><br />{p.reportedBy?.email ?? '—'}{p.reportedAt ? ` · ${new Date(p.reportedAt).toLocaleString('en-NG')}` : ''}</div>
            <div><span className="muted">Collected at</span><br />{p.collectedAt ? new Date(p.collectedAt).toLocaleString('en-NG') : p.transferredAt ? new Date(p.transferredAt).toLocaleString('en-NG') : '—'}{p.serviceLocation ? ` · ${p.serviceLocation.name}` : ''}</div>
            <div><span className="muted">Verified by</span><br />{p.verifiedBy?.email ?? '—'}{p.verificationReference ? ` · ${p.verificationReference}` : ''}</div>
            <div><span className="muted">Reconciled by</span><br />{p.reconciledBy?.email ?? '—'}{p.settlementReference ? ` · ${p.settlementReference}` : ''}</div>
          </div>
          {p.note && <div className="banner info" style={{ margin: 0 }}>{p.note}</div>}
          {p.disputeReason && <div className="banner warn" style={{ margin: 0 }}><strong>Dispute:</strong> {p.disputeReason}</div>}
          {p.rejectionReason && <div className="banner error" style={{ margin: 0 }}><strong>Rejected:</strong> {p.rejectionReason}</div>}
          {p.failureReason && <div className="banner warn" style={{ margin: 0 }}>{p.failureReason}</div>}
          {p.proofs.length > 0 && (
            <div>
              <h3 style={{ marginBottom: 4 }}>Customer's proof</h3>
              <p className="muted small" style={{ margin: '0 0 6px' }}>Supporting evidence only. Always confirm against bank records.</p>
              {p.proofs.map((f: any) => (
                <button key={f.id} className="btn sm" style={{ marginRight: 6 }} onClick={() => openProtectedFile(`/payments/proofs/${f.id}`).catch((e) => toast(e.message, 'error'))}>{f.fileName}</button>
              ))}
            </div>
          )}
          <div>
            <h3 style={{ marginBottom: 6 }}>History</h3>
            {p.events.map((e: any) => (
              <div key={e.id} className="small"><span className="muted">{new Date(e.createdAt).toLocaleString('en-NG')}</span> — {e.eventType}</div>
            ))}
          </div>
        </>
      )}
      {action && p && <ActionDialog action={action} payment={p} onClose={() => setAction(null)} onDone={() => { setAction(null); void payment.reload(); onChanged(); }} />}
    </Modal>
  );
}

function ActionDialog({ action, payment, onClose, onDone }: { action: Exclude<Action, null>; payment: any; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction();
  const [amount, setAmount] = useState<number | null>(action === 'refund' ? null : payment.claimedAmountMinor ?? payment.amountMinor);
  const [text, setText] = useState('');
  const config = {
    confirm: { title: 'Confirm funds received', label: 'Bank statement line / cash book reference', btn: 'Confirm funds', path: 'confirm-funds', ok: 'Funds confirmed' },
    reject: { title: 'Reject payment', label: 'Reason (shown to the customer)', btn: 'Reject', path: 'reject', ok: 'Payment rejected' },
    dispute: { title: 'Open a dispute', label: 'What needs investigating?', btn: 'Open dispute', path: 'dispute', ok: 'Dispute opened' },
    resolve: { title: 'Resolve dispute', label: 'Outcome of the investigation', btn: 'Resolve', path: 'resolve-dispute', ok: 'Dispute resolved' },
    reverse: { title: 'Reverse payment', label: 'Reason (shown to the customer)', btn: 'Reverse payment', path: 'reverse', ok: 'Payment reversed' },
    reconcile: { title: 'Reconcile', label: 'Bank settlement / cash banking reference', btn: 'Mark reconciled', path: 'reconcile', ok: 'Payment reconciled' },
    refund: { title: 'Refund through Paystack', label: 'Reason for the refund', btn: 'Refund', path: 'refunds', ok: 'Refund requested' },
  }[action];
  const valid = text.trim().length >= 3 && (action !== 'confirm' || (amount !== null && amount > 0));
  const body =
    action === 'confirm' ? { receivedAmountMinor: amount, verificationReference: text.trim() }
    : action === 'resolve' ? { note: text.trim() }
    : action === 'reconcile' ? { settlementReference: text.trim() }
    : action === 'refund' ? { reason: text.trim(), ...(amount ? { amountMinor: amount } : {}) }
    : { reason: text.trim() };
  const save = () => run(() => post(`/admin/payments/${payment.id}/${config.path}`, body), config.ok).then((ok) => ok && onDone());
  return (
    <Modal title={config.title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!valid || busy} onClick={() => void save()}>{config.btn}</button></>}>
      {action === 'confirm' && (
        <>
          <div className="banner warn" style={{ margin: 0 }}>Check the money in the bank statement or cash book. Do not rely on a screenshot or on what was reported.</div>
          <Field label="Amount actually received (₦)"><MoneyInput value={amount} onChange={setAmount} /></Field>
        </>
      )}
      {action === 'refund' && <Field label="Amount (₦)" hint={`Leave empty to refund the full ${formatNaira(payment.amountMinor)}.`}><MoneyInput value={amount} onChange={setAmount} /></Field>}
      <Field label={config.label}>
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
    </Modal>
  );
}

