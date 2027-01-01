import { useMemo, useState } from 'react';
import { useAccess } from '../access';
import { contactEmail, contactPhone, getAll, patch } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import { useTrash } from '../components/trash';
import { Field, Modal, MoneyInput, PageHead, StatusPill, Tabs, useAction, useLoad, when as at } from '../components/ui';
import { formatNaira } from '../money';

type Tab = 'pharmacy' | 'spa' | 'other';
const PHARMACY = 'pharmacy-laboratory';
const SPA = 'spa-wellness';

interface Booking {
  id: string;
  bookingNumber: string;
  status: string;
  scheduledStart: string | null;
  paymentStatus: string;
  createdAt: string;
  scheduledEnd?: string | null;
  priceMinor: number | null;
  customerNote: string | null;
  details: Record<string, unknown> | null;
  atHome?: boolean;
  serviceAddress?: HomeAddress | null;
  divisionId: string;
  offering: { name: string; pricingType: string; category?: string | null };
  user: { email: string; phone: string | null };
}
interface Appointment {
  id: string;
  appointmentNumber: string;
  priceMinor: number;
  paymentStatus: string;
  createdAt: string;
  status: string;
  startsAt: string;
  customerNote: string | null;
  atHome?: boolean;
  homeAddress?: HomeAddress | null;
  treatment: { name: string };
  practitioner: { displayName: string } | null;
  user: { email: string; phone: string | null };
}

interface HomeAddress { recipientName?: string; phone?: string; line1?: string; line2?: string | null; landmark?: string | null; city?: string; state?: string }
/** "At home: 2 Test Street, near the market, Wuye, FCT · Ada 0803…" for a home visit. */
function HomeVisit({ address }: { address?: HomeAddress | null }) {
  if (!address) return null;
  const where = [address.line1, address.line2, address.landmark && `near ${address.landmark}`, address.city, address.state].filter(Boolean).join(', ');
  return <div className="small"><strong>At home:</strong> {where}{address.recipientName ? ` · ${address.recipientName}` : ''}{address.phone ? ` ${address.phone}` : ''}</div>;
}

const when = (s: string | null) => (s ? at(s) : 'No time chosen');
type State = 'open' | 'done' | 'all';
const OPEN = ['REQUESTED', 'PENDING', 'CONFIRMED', 'IN_PROGRESS'];
const inState = (s: State) => (b: { status: string }) => s === 'all' || OPEN.includes(b.status) === (s === 'open');
function StateTabs({ value, onChange }: { value: State; onChange: (s: State) => void }) {
  return <Tabs<State> value={value} onChange={onChange} options={[{ value: 'open', label: 'To do' }, { value: 'done', label: 'Finished' }, { value: 'all', label: 'All' }]} />;
}
const NEXT: Record<string, [string, string, boolean?][]> = {
  REQUESTED: [['CONFIRMED', 'Confirm'], ['CANCELLED', 'Cancel', true]],
  PENDING: [['CONFIRMED', 'Confirm'], ['CANCELLED', 'Cancel', true]],
  CONFIRMED: [['COMPLETED', 'Complete'], ['NO_SHOW', 'No show', true], ['CANCELLED', 'Cancel', true]],
  IN_PROGRESS: [['COMPLETED', 'Complete']],
};

/** Requests for spa, pharmacy and laboratory services, from any channel that books through the API. */
export function BookingsPage() {
  const { can } = useAccess();
  const tabs: { value: Tab; label: string }[] = [
    ...(can({ any: ['bookings:read'], division: PHARMACY }) ? [{ value: 'pharmacy' as Tab, label: 'Pharmacy & laboratory' }] : []),
    ...(can({ any: ['bookings:read'], division: SPA }) ? [{ value: 'spa' as Tab, label: 'Spa' }] : []),
    { value: 'other', label: 'Other services' },
  ];
  const [tab, setTab] = useState<Tab>(tabs[0].value);
  return (
    <>
      <PageHead title="Bookings" subtitle="Confirm, price and complete what customers have booked. Payment shows whether the money has been received." />
      <div className="toolbar"><Tabs<Tab> value={tabs.some((t) => t.value === tab) ? tab : tabs[0].value} onChange={setTab} options={tabs} /></div>
      {tab === 'spa' ? <SpaBookings /> : <ServiceBookings key={tab} tab={tab} />}
    </>
  );
}

const SPA_COLUMNS: Column<Appointment>[] = [
  { key: 'treatment', label: 'Treatment', title: true, value: (a) => `${a.treatment.name} ${a.appointmentNumber}`, cell: (a) => <><strong>{a.treatment.name}</strong><div className="muted small mono">{a.appointmentNumber}</div>{a.atHome && <HomeVisit address={a.homeAddress} />}{a.customerNote && <div className="muted small">{a.customerNote}</div>}</> },
  { key: 'customer', label: 'Customer', value: (a) => contactEmail(a.user), cell: (a) => <>{contactEmail(a.user)}<div className="muted small">{contactPhone(a.user)}</div></> },
  { key: 'when', label: 'When', first: 'desc', value: (a) => a.startsAt, cell: (a) => <span className="small">{when(a.startsAt)}</span> },
  { key: 'booked', label: 'Booked on', first: 'desc', value: (a) => a.createdAt, cell: (a) => <span className="small">{when(a.createdAt)}</span> },
  { key: 'therapist', label: 'Therapist', value: (a) => a.practitioner?.displayName, cell: (a) => <span className="small">{a.practitioner?.displayName ?? <span className="muted">Any</span>}</span> },
  { key: 'price', label: 'Price', num: true, money: true, first: 'desc', value: (a) => a.priceMinor, cell: (a) => formatNaira(a.priceMinor) },
  { key: 'payment', label: 'Payment', value: (a) => a.paymentStatus, cell: (a) => <StatusPill status={a.paymentStatus} /> },
  { key: 'status', label: 'Status', value: (a) => a.status, cell: (a) => <StatusPill status={a.status} /> },
];

function SpaBookings() {
  const { can } = useAccess();
  const list = useLoad(() => getAll<Appointment>('/admin/spa/appointments'));
  const [state, setState] = useState<State>('open');
  const { run } = useAction();
  const trash = useTrash('appointment', list.reload);
  const rows = useMemo(() => list.data?.filter(inState(state)), [list.data, state]);
  const move = (a: Appointment, status: string, label: string) =>
    run(async () => {
      await patch(`/admin/spa/appointments/${a.id}`, { status });
      await list.reload();
    }, `Appointment: ${label.toLowerCase()}`);
  return (
    <DataTable
      rows={rows}
      loading={list.loading}
      error={list.error}
      columns={SPA_COLUMNS}
      id={(a) => a.id}
      name={(a) => a.appointmentNumber}
      noun={['booking', 'bookings']}
      empty="No spa bookings here."
      initialSort={{ key: 'booked', dir: 'desc' }}
      search="Search customer or treatment"
      filters={<StateTabs value={state} onChange={setState} />}
      exportName="nimpat-spa-bookings"
      actions={(a) => (NEXT[a.status] ?? []).map(([to, label, danger]) => <button key={to} className={`btn sm ${danger ? 'danger' : 'primary'}`} onClick={() => void move(a, to, label)}>{label}</button>)}
      onDelete={can({ any: ['bookings:manage'], division: SPA }) ? trash : undefined}
    />
  );
}

const SERVICE_COLUMNS: Column<Booking>[] = [
  { key: 'service', label: 'Booking', title: true, value: (b) => `${b.offering.name} ${b.bookingNumber}`, cell: (b) => (
    <>
      <strong>{b.offering.name}</strong>
      <div className="muted small mono">{b.bookingNumber}{b.offering.category ? ` · ${b.offering.category}` : ''}</div>
      {b.atHome && <HomeVisit address={b.serviceAddress} />}
      {b.customerNote && <div className="muted small">{b.customerNote}</div>}
      {b.details && <div className="muted small">{Object.entries(b.details).map(([k, v]) => `${k}: ${String(v)}`).join(' · ')}</div>}
    </>
  ) },
  { key: 'customer', label: 'Customer', value: (b) => contactEmail(b.user), cell: (b) => <>{contactEmail(b.user)}<div className="muted small">{contactPhone(b.user)}</div></> },
  { key: 'when', label: 'When', first: 'desc', value: (b) => b.scheduledStart, cell: (b) => <span className="small">{when(b.scheduledStart)}{b.scheduledStart && b.scheduledEnd && <div className="muted">until {when(b.scheduledEnd)}</div>}</span> },
  { key: 'booked', label: 'Booked on', first: 'desc', value: (b) => b.createdAt, cell: (b) => <span className="small">{when(b.createdAt)}</span> },
  { key: 'price', label: 'Price', num: true, money: true, first: 'desc', value: (b) => b.priceMinor, cell: (b) => (b.priceMinor !== null ? formatNaira(b.priceMinor) : <span className="muted">To be quoted</span>) },
  { key: 'payment', label: 'Payment', value: (b) => b.paymentStatus, cell: (b) => <StatusPill status={b.paymentStatus} /> },
  { key: 'status', label: 'Status', value: (b) => b.status, cell: (b) => <StatusPill status={b.status} /> },
];

function ServiceBookings({ tab }: { tab: Tab }) {
  const { divisions, can } = useAccess();
  const pharmacyId = divisions.find((d) => d.slug === PHARMACY)?.id;
  const list = useLoad(() => getAll<Booking>(`/admin/services/bookings${tab === 'pharmacy' ? `?division=${PHARMACY}` : ''}`), [tab]);
  const [state, setState] = useState<State>('open');
  const [pricing, setPricing] = useState<Booking | null>(null);
  const { run } = useAction();
  const trash = useTrash('booking', list.reload);
  const rows = useMemo(() => list.data?.filter((b) => tab === 'pharmacy' || b.divisionId !== pharmacyId).filter(inState(state)), [list.data, tab, pharmacyId, state]);
  const move = (b: Booking, status: string, label: string) =>
    run(async () => {
      await patch(`/admin/services/bookings/${b.id}`, { status });
      await list.reload();
    }, `${b.bookingNumber}: ${label.toLowerCase()}`);
  return (
    <>
      <DataTable
        rows={rows}
        loading={list.loading}
        error={list.error}
        columns={SERVICE_COLUMNS}
        id={(b) => b.id}
        name={(b) => b.bookingNumber}
        noun={['booking', 'bookings']}
        empty="No bookings here."
        initialSort={{ key: 'booked', dir: 'desc' }}
        search="Search customer, service or number"
        filters={<StateTabs value={state} onChange={setState} />}
        exportName="nimpat-bookings"
        actions={(b) => <>
          {b.status === 'REQUESTED' && <button className="btn sm" onClick={() => setPricing(b)}>Price and request payment</button>}
          {(NEXT[b.status] ?? []).map(([to, label, danger]) => <button key={to} className={`btn sm ${danger ? 'danger' : 'primary'}`} onClick={() => void move(b, to, label)}>{label}</button>)}
        </>}
        onDelete={can({ any: ['bookings:manage'] }) ? trash : undefined}
      />
      {pricing && <PriceForm booking={pricing} onClose={() => setPricing(null)} onSaved={() => { setPricing(null); void list.reload(); }} />}
    </>
  );
}

function PriceForm({ booking, onClose, onSaved }: { booking: Booking; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const [price, setPrice] = useState<number | null>(booking.priceMinor);
  const save = () => run(() => patch(`/admin/services/bookings/${booking.id}`, { priceMinor: price, status: 'PENDING' }), 'Sent for payment').then((ok) => ok && onSaved());
  return (
    <Modal title={`Price ${booking.offering.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!price || busy} onClick={() => void save()}>Request payment</button></>}>
      <Field label="Price (₦)" hint="The customer is asked to pay this amount"><MoneyInput value={price} onChange={setPrice} /></Field>
    </Modal>
  );
}
