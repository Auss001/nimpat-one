import { useState } from 'react';
import { useAccess } from '../access';
import { contactEmail, contactPhone, getAll, patch } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import { useTrash } from '../components/trash';
import { day, PageHead, StatusPill, Tabs, useAction, useConfirm, useLoad } from '../components/ui';
import { formatNaira } from '../money';

interface Reservation {
  room: { id: string; name: string } | null;
  id: string;
  reservationNumber: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  guests: number;
  status: string;
  paymentStatus: string;
  createdAt: string;
  amountPaidMinor: number;
  depositRequiredMinor: number;
  totalMinor: number;
  unit: { name: string; property: { name: string } };
  user: { email: string; phone: string | null; customerProfile: { firstName: string; lastName: string } | null };
}

const ACTIONS: Record<string, { to: string; label: string; danger?: boolean }[]> = {
  HOLD: [{ to: 'CONFIRMED', label: 'Approve' }, { to: 'CANCELLED', label: 'Cancel', danger: true }],
  CONFIRMED: [{ to: 'CHECKED_IN', label: 'Check in' }, { to: 'CANCELLED', label: 'Cancel', danger: true }],
  CHECKED_IN: [{ to: 'COMPLETED', label: 'Check out' }],
};

const guest = (r: Reservation) => (r.user.customerProfile ? `${r.user.customerProfile.firstName} ${r.user.customerProfile.lastName}` : contactEmail(r.user));
const COLUMNS: Column<Reservation>[] = [
  { key: 'number', label: 'Reservation', title: true, value: (r) => r.reservationNumber, cell: (r) => <strong className="mono">{r.reservationNumber}</strong> },
  { key: 'guest', label: 'Guest', value: guest, cell: (r) => <>{guest(r)}<div className="muted small">{contactPhone(r.user) ?? contactEmail(r.user)}</div></> },
  { key: 'flat', label: 'Apartment', value: (r) => `${r.unit.property.name} ${r.unit.name} ${r.room?.name ?? ''}`, cell: (r) => <>{r.room ? `${r.room.name}, ${r.unit.name}` : r.unit.name}<div className="muted small">{r.unit.property.name}{r.room ? ' · one room' : ''}</div></> },
  { key: 'arrives', label: 'Arrives', first: 'desc', value: (r) => r.checkIn, cell: (r) => <span className="small">{day(r.checkIn)}</span> },
  { key: 'leaves', label: 'Leaves', first: 'desc', value: (r) => r.checkOut, cell: (r) => <span className="small">{day(r.checkOut)}<div className="muted">{r.nights} night{r.nights > 1 ? 's' : ''} · {r.guests} guest{r.guests > 1 ? 's' : ''}</div></span> },
  { key: 'total', label: 'Total', num: true, money: true, first: 'desc', value: (r) => r.totalMinor, cell: (r) => formatNaira(r.totalMinor) },
  { key: 'paid', label: 'Paid', num: true, money: true, first: 'desc', value: (r) => r.amountPaidMinor, cell: (r) => <>{formatNaira(r.amountPaidMinor)}{r.depositRequiredMinor > 0 && <div className="muted small">deposit {formatNaira(r.depositRequiredMinor)}</div>}</> },
  { key: 'payment', label: 'Payment', value: (r) => r.paymentStatus, cell: (r) => <StatusPill status={r.paymentStatus} /> },
  { key: 'status', label: 'Status', value: (r) => r.status, cell: (r) => <StatusPill status={r.status} /> },
];

type Filter = 'upcoming' | 'CONFIRMED' | 'CHECKED_IN' | 'HOLD' | 'all';

export function ReservationsPage() {
  const { can } = useAccess();
  const [filter, setFilter] = useState<Filter>('upcoming');
  const today = new Date().toISOString().slice(0, 10);
  // "All" also covers past stays and bookings that lapsed.
  const query = filter === 'all' ? '' : `?from=${today}${filter === 'upcoming' ? '' : `&status=${filter}`}`;
  const list = useLoad(() => getAll<Reservation>(`/admin/apartments/reservations${query}`).then((r) => (filter === 'upcoming' ? r.filter((x) => !['CANCELLED', 'EXPIRED'].includes(x.status)) : r)), [filter]);
  const { run, busy } = useAction();
  const { ask, dialog } = useConfirm();
  const trash = useTrash('reservation', list.reload);
  const move = (r: Reservation, to: string, label: string) =>
    run(async () => {
      await patch(`/admin/apartments/reservations/${r.id}/status`, { status: to });
      await list.reload();
    }, `${r.reservationNumber}: ${label.toLowerCase()}`);

  return (
    <>
      <PageHead title="Apartment reservations" subtitle="Unpaid holds expire by themselves. Approve is only for holds whose payment rules ask for staff approval." />
      <div className="toolbar">
        <Tabs<Filter> value={filter} onChange={setFilter} options={[{ value: 'upcoming', label: 'Upcoming' }, { value: 'CONFIRMED', label: 'Confirmed' }, { value: 'CHECKED_IN', label: 'In house' }, { value: 'HOLD', label: 'On hold' }, { value: 'all', label: 'All, with past' }]} />
      </div>
      {dialog}
      <DataTable
        key={filter}
        rows={list.data}
        loading={list.loading}
        error={list.error}
        columns={COLUMNS}
        id={(r) => r.id}
        name={(r) => r.reservationNumber}
        noun={['reservation', 'reservations']}
        empty="No reservations here."
        initialSort={{ key: 'arrives', dir: filter === 'all' ? 'desc' : 'asc' }}
        search="Search guest, flat or number"
        exportName="nimpat-reservations"
        actions={(r) => (ACTIONS[r.status] ?? []).map((a) => (
          <button key={a.to} className={`btn sm ${a.danger ? 'danger' : 'primary'}`} disabled={busy}
            onClick={() => (a.danger ? ask(`Cancel ${r.reservationNumber}? The guest will be notified.`, () => void move(r, a.to, a.label), 'Cancel reservation') : void move(r, a.to, a.label))}>{a.label}</button>
        ))}
        onDelete={can({ any: ['bookings:manage'], division: 'luxury-apartments' }) ? trash : undefined}
      />
    </>
  );
}
