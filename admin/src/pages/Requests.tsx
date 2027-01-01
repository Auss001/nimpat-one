import { useState } from 'react';
import { useAccess } from '../access';
import { contactEmail, contactPhone, getAll, patch, post } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import { useTrash } from '../components/trash';
import { Field, Modal, MoneyInput, PageHead, StatusPill, Tabs, useAction, useLoad, when as at } from '../components/ui';
import { formatNaira } from '../money';

type Tab = 'cars' | 'quotes' | 'logistics' | 'deliveries';
const words = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/_/g, ' ');
const when = (s: string | null | undefined) => (s ? at(s) : '—');
const customer: Column<any> = { key: 'customer', label: 'Customer', value: (q) => contactEmail(q.user), cell: (q) => <>{contactEmail(q.user)}<div className="muted small">{contactPhone(q.user)}</div></> };
const received: Column<any> = { key: 'received', label: 'Received', first: 'desc', value: (q) => q.createdAt, cell: (q) => <span className="small">{when(q.createdAt)}</span> };
const NEWEST = { key: 'received', dir: 'desc' as const };
const place = (a: any) => (a ? [a.line1, a.city, a.state].filter(Boolean).join(', ') : '—');

export function RequestsPage() {
  const { can } = useAccess();
  const all: { value: Tab; label: string; permission: string }[] = [
    { value: 'cars', label: 'Car enquiries', permission: 'inquiries:manage' },
    { value: 'quotes', label: 'Quotations', permission: 'quotations:manage' },
    { value: 'logistics', label: 'Logistics', permission: 'logistics:manage' },
    { value: 'deliveries', label: 'Deliveries', permission: 'deliveries:manage' },
  ];
  const options = all.filter((o) => can({ any: [o.permission] }));
  const [tab, setTab] = useState<Tab>(options[0]?.value ?? 'cars');
  return (
    <>
      <PageHead title="Customer requests" subtitle="Everything customers have asked for that needs a person to answer." />
      <div className="toolbar"><Tabs<Tab> value={tab} onChange={setTab} options={options.map(({ value, label }) => ({ value, label }))} /></div>
      {tab === 'cars' && <CarEnquiries />}
      {tab === 'quotes' && <Quotations />}
      {tab === 'logistics' && <Logistics />}
      {tab === 'deliveries' && <Deliveries />}
    </>
  );
}

const ENQUIRY: Record<string, string> = { NEW: 'New', CONTACTED: 'Contacted', SCHEDULED: 'Scheduled', CLOSED_WON: 'Closed: sold', CLOSED_LOST: 'Closed: not sold' };

function CarEnquiries() {
  const list = useLoad(() => getAll<any>('/admin/vehicles/inquiries/all'));
  const { run } = useAction();
  const trash = useTrash('enquiry', list.reload);
  const setStatus = (ids: string[], status: string, clear?: () => void) =>
    run(() => Promise.all(ids.map((id) => patch(`/admin/vehicles/inquiries/${id}`, { status }))), 'Enquiry updated').then(() => { clear?.(); return list.reload(); });
  const columns: Column<any>[] = [
    { key: 'car', label: 'Car', title: true, value: (i) => `${i.vehicle.make} ${i.vehicle.model} ${i.vehicle.year}`, cell: (i) => <strong>{i.vehicle.year} {i.vehicle.make} {i.vehicle.model}</strong> },
    { key: 'customer', label: 'Customer', value: (i) => `${i.contactName} ${i.contactPhone} ${i.contactEmail}`, cell: (i) => <>{i.contactName}<div className="muted small"><a href={`tel:${i.contactPhone}`}>{i.contactPhone}</a> · {i.contactEmail}</div></> },
    { key: 'wants', label: 'Wants', value: (i) => `${words(i.type)}${i.message ? `: ${i.message}` : ''}`, cell: (i) => <>{words(i.type)}{i.message && <div className="muted small">{i.message}</div>}</> },
    { key: 'date', label: 'Preferred date', first: 'desc', value: (i) => i.preferredDate, cell: (i) => <span className="small">{when(i.preferredDate)}</span> },
    received,
    { key: 'status', label: 'Status', value: (i) => ENQUIRY[i.status], cell: (i) => <select aria-label="Status" value={i.status} onChange={(e) => void setStatus([i.id], e.target.value)}>{Object.entries(ENQUIRY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select> },
  ];
  return (
    <>
      <p className="muted small page-note">To let a customer pay a deposit on a hold request, set it to Scheduled.</p>
      <DataTable rows={list.data} loading={list.loading} error={list.error} columns={columns} id={(i) => i.id} name={(i) => i.contactName} noun={['enquiry', 'enquiries']} empty="No car enquiries yet." initialSort={NEWEST} search="Search car or customer" exportName="nimpat-car-enquiries" onDelete={trash}
        bulk={(ids, _, clear) => <button className="btn sm" onClick={() => void setStatus(ids, 'CONTACTED', clear)}>Mark contacted</button>} />
    </>
  );
}

const QUOTES: Column<any>[] = [
  { key: 'subject', label: 'Request', title: true, value: (q) => `${q.subject} ${q.quoteNumber}`, cell: (q) => <><strong>{q.subject}</strong><div className="muted small mono">{q.quoteNumber}</div><div className="muted small">{q.requestDetails}</div></> },
  customer,
  received,
  { key: 'total', label: 'Total', num: true, money: true, first: 'desc', value: (q) => q.totalMinor, cell: (q) => (q.totalMinor != null ? formatNaira(q.totalMinor) : '—') },
  { key: 'status', label: 'Status', value: (q) => q.status, cell: (q) => <StatusPill status={q.status} /> },
];

function Quotations() {
  const list = useLoad(() => getAll<any>('/admin/quotations'));
  const [open, setOpen] = useState<any>(null);
  const trash = useTrash('quotation', list.reload);
  return (
    <>
      <DataTable rows={list.data} loading={list.loading} error={list.error} columns={QUOTES} id={(q) => q.id} name={(q) => q.quoteNumber} noun={['quotation', 'quotations']} empty="No quotation requests yet." initialSort={NEWEST} search="Search request or customer" exportName="nimpat-quotations" onDelete={trash}
        actions={(q) => ['REQUESTED', 'UNDER_REVIEW', 'SENT'].includes(q.status) && <button className="btn sm primary" onClick={() => setOpen(q)}>{q.status === 'SENT' ? 'Revise' : 'Price and send'}</button>} />
      {open && <SendQuote quote={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); void list.reload(); }} />}
    </>
  );
}

function SendQuote({ quote, onClose, onDone }: { quote: any; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction();
  const [items, setItems] = useState<{ description: string; quantity: number; unitPriceMinor: number | null }[]>(
    quote.items?.length ? quote.items.map((i: any) => ({ description: i.description, quantity: i.quantity, unitPriceMinor: i.unitPriceMinor })) : [{ description: '', quantity: 1, unitPriceMinor: null }],
  );
  const [validUntil, setValidUntil] = useState('');
  const update = (n: number, change: object) => setItems((xs) => xs.map((x, i) => (i === n ? { ...x, ...change } : x)));
  const total = items.reduce((sum, i) => sum + (i.unitPriceMinor ?? 0) * i.quantity, 0);
  const valid = !!validUntil && total > 0 && items.every((i) => i.description.trim() && i.quantity > 0 && i.unitPriceMinor !== null);
  const send = () =>
    run(
      () => post(`/admin/quotations/${quote.id}/send`, { items: items.map((i) => ({ ...i, description: i.description.trim() })), validUntil: new Date(`${validUntil}T23:59:00+01:00`).toISOString() }),
      'Quotation sent',
    ).then((ok) => ok && onDone());
  return (
    <Modal
      title={`Price: ${quote.subject}`}
      onClose={onClose}
      wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!valid || busy} onClick={() => void send()}>Send {formatNaira(total)}</button></>}
    >
      <p className="muted" style={{ margin: 0 }}>{quote.requestDetails}</p>
      {items.map((item, n) => (
        <div key={n} className="form-grid">
          <Field label="What is it?"><input value={item.description} onChange={(e) => update(n, { description: e.target.value })} /></Field>
          <Field label="Quantity"><input inputMode="numeric" value={item.quantity} onChange={(e) => update(n, { quantity: Math.max(1, Number(e.target.value) || 1) })} /></Field>
          <Field label="Price each (₦)"><MoneyInput value={item.unitPriceMinor} onChange={(v) => update(n, { unitPriceMinor: v })} /></Field>
        </div>
      ))}
      <div><button className="btn sm" onClick={() => setItems((xs) => [...xs, { description: '', quantity: 1, unitPriceMinor: null }])}>Add a line</button></div>
      <Field label="Valid until"><input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field>
    </Modal>
  );
}

// Requested, quoted and confirmed are set by the quote and the payment, not by hand.
const LOGISTICS = ['PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED'];

const SHIPMENTS: Column<any>[] = [
  { key: 'tracking', label: 'Tracking', title: true, value: (r) => r.trackingNumber, cell: (r) => <><strong className="mono">{r.trackingNumber}</strong><div className="muted small">{words(r.type)}</div></> },
  customer,
  { key: 'route', label: 'Route', value: (r) => `${place(r.originAddress)} to ${place(r.destinationAddress)}`, cell: (r) => <span className="small">{place(r.originAddress)} → {place(r.destinationAddress)}</span> },
  { key: 'package', label: 'Package', value: (r) => r.packageDescription, cell: (r) => <span className="small">{r.packageDescription}</span> },
  received,
  { key: 'price', label: 'Price', num: true, money: true, first: 'desc', value: (r) => r.quotedPriceMinor, cell: (r) => (r.quotedPriceMinor != null ? formatNaira(r.quotedPriceMinor) : '—') },
  { key: 'status', label: 'Status', value: (r) => r.status, cell: (r) => <StatusPill status={r.status} /> },
];

function Logistics() {
  const list = useLoad(() => getAll<any>('/admin/logistics/requests'));
  const [quote, setQuote] = useState<any>(null);
  const [event, setEvent] = useState<any>(null);
  const trash = useTrash('logistics', list.reload);
  return (
    <>
      <DataTable rows={list.data} loading={list.loading} error={list.error} columns={SHIPMENTS} id={(r) => r.id} name={(r) => r.trackingNumber} noun={['request', 'requests']} empty="No logistics requests yet." initialSort={NEWEST} search="Search tracking, customer or place" exportName="nimpat-logistics" onDelete={trash}
        actions={(r) => <>
          {['REQUESTED', 'QUOTED'].includes(r.status) && <button className="btn sm primary" onClick={() => setQuote(r)}>Quote</button>}
          {!['DELIVERED', 'CANCELLED'].includes(r.status) && <button className="btn sm" onClick={() => setEvent(r)}>Update</button>}
        </>} />
      {quote && <LogisticsQuote request={quote} onClose={() => setQuote(null)} onDone={() => { setQuote(null); void list.reload(); }} />}
      {event && <LogisticsEvent request={event} onClose={() => setEvent(null)} onDone={() => { setEvent(null); void list.reload(); }} />}
    </>
  );
}

function LogisticsQuote({ request, onClose, onDone }: { request: any; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction();
  const [price, setPrice] = useState<number | null>(request.quotedPriceMinor);
  const save = () => run(() => post(`/admin/logistics/requests/${request.id}/quote`, { quotedPriceMinor: price }), 'Quote sent').then((ok) => ok && onDone());
  return (
    <Modal title={`Quote ${request.trackingNumber}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!price || busy} onClick={() => void save()}>Send quote</button></>}>
      <Field label="Price (₦)"><MoneyInput value={price} onChange={setPrice} /></Field>
    </Modal>
  );
}

function LogisticsEvent({ request, onClose, onDone }: { request: any; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction();
  const [status, setStatus] = useState<string>(LOGISTICS.includes(request.status) ? request.status : LOGISTICS[0]);
  const [location, setLocation] = useState('');
  const [note, setNote] = useState('');
  const save = () =>
    run(() => post(`/admin/logistics/requests/${request.id}/events`, { status, ...(location.trim() ? { location: location.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) }), 'Tracking updated').then((ok) => ok && onDone());
  return (
    <Modal title={`Update ${request.trackingNumber}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void save()}>Save</button></>}>
      <Field label="Status"><select value={status} onChange={(e) => setStatus(e.target.value)}>{LOGISTICS.map((s) => <option key={s} value={s}>{words(s)}</option>)}</select></Field>
      <Field label="Where is it? (optional)"><input value={location} onChange={(e) => setLocation(e.target.value)} /></Field>
      <Field label="Note for the customer (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  );
}

const DELIVERY = ['PENDING', 'SCHEDULED', 'DISPATCHED', 'DELIVERED', 'FAILED', 'RETURNED', 'CANCELLED'];

function Deliveries() {
  const list = useLoad(() => getAll<any>('/admin/delivery/deliveries'));
  const { run, busy } = useAction();
  const [failed, setFailed] = useState<any>(null);
  const [reason, setReason] = useState('');
  const save = (d: any, status: string, failureReason?: string) =>
    run(() => patch(`/admin/delivery/deliveries/${d.id}`, { status, ...(failureReason ? { failureReason } : {}) }), 'Delivery updated').then(() => list.reload());
  const columns: Column<any>[] = [
    { key: 'order', label: 'Order', title: true, value: (d) => d.order?.orderNumber, cell: (d) => <strong className="mono">{d.order?.orderNumber}</strong> },
    { key: 'to', label: 'Deliver to', value: (d) => `${d.order?.deliveryAddress?.recipientName ?? ''} ${d.order?.deliveryAddress?.phone ?? ''} ${place(d.order?.deliveryAddress)}`, cell: (d) => { const a = d.order?.deliveryAddress; return <span className="small">{a?.recipientName}{a?.phone && <> · <a href={`tel:${a.phone}`}>{a.phone}</a></>}<div className="muted">{place(a)}</div></span>; } },
    { key: 'zone', label: 'Zone', value: (d) => d.zone?.name },
    received,
    { key: 'total', label: 'Order total', num: true, money: true, first: 'desc', value: (d) => d.order?.totalMinor, cell: (d) => formatNaira(d.order?.totalMinor) },
    { key: 'status', label: 'Status', value: (d) => d.status, cell: (d) => <select aria-label="Delivery status" value={d.status} onChange={(e) => { if (e.target.value === 'FAILED') { setReason(''); setFailed(d); } else void save(d, e.target.value); }}>{DELIVERY.map((s) => <option key={s} value={s}>{words(s)}</option>)}</select> },
  ];
  return (
    <>
      <DataTable rows={list.data} loading={list.loading} error={list.error} columns={columns} id={(d) => d.id} name={(d) => d.order?.orderNumber ?? 'delivery'} noun={['delivery', 'deliveries']} empty="No deliveries yet." initialSort={NEWEST} search="Search order, person or place" exportName="nimpat-deliveries" />
      {failed && (
        <Modal title="Why did the delivery fail?" onClose={() => setFailed(null)} footer={<><button className="btn" onClick={() => setFailed(null)}>Cancel</button><button className="btn primary" disabled={busy || reason.trim().length < 3} onClick={() => { void save(failed, 'FAILED', reason.trim()); setFailed(null); }}>Save</button></>}>
          <Field label="Reason"><input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: nobody was at home" /></Field>
        </Modal>
      )}
    </>
  );
}
