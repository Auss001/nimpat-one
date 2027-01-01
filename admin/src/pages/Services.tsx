import { useMemo, useState } from 'react';
import { get, patch, post } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import { useTrash } from '../components/trash';
import { PhotoManager, type PhotoTarget } from '../components/PhotoManager';
import { Field, InlinePrice, Modal, MoneyInput, PageHead, Tabs, useAction, useLoad, InAppPill, type InApp } from '../components/ui';
import { formatNaira } from '../money';

type Mode = 'AT_VENUE' | 'AT_HOME' | 'EITHER';
interface Offering {
  /** Whether customers can see it right now, worked out by the server with the app's own rules. */
  inApp?: InApp;
  id: string;
  code: string;
  name: string;
  description: string | null;
  category: string | null;
  serviceMode: Mode;
  homeFeeMinor: number | null;
  sortOrder: number;
  pricingType: 'FIXED' | 'STARTING_FROM' | 'QUOTE_REQUIRED';
  basePriceMinor: number | null;
  depositMinor: number | null;
  durationMinutes: number | null;
  isActive: boolean;
  verification: string;
  imageUrl: string | null;
  division: { code: string; name: string; slug: string };
}

/** Each department, with the kinds of service it usually lists (only suggestions: any category can be typed). */
const DIVISIONS: { slug: string; label: string; categories: string[] }[] = [
  { slug: 'pharmacy-laboratory', label: 'Pharmacy & laboratory', categories: ['Lab tests', 'Consultations', 'Home sample collection', 'Health checks'] },
  { slug: 'spa-wellness', label: 'Spa & wellness', categories: ['Home services', 'Packages', 'Bridal & events'] },
  { slug: 'automobiles', label: 'Automobiles', categories: ['Car hire', 'Hire purchase', 'Servicing & repairs', 'Inspection', 'Car care'] },
  { slug: 'transport-logistics', label: 'Transport & logistics', categories: ['Parcels & dispatch', 'Haulage', 'Moving', 'Airport transfers', 'Chartered buses'] },
  { slug: 'media-events-rentals', label: 'Media, events & rentals', categories: ['Equipment rental', 'Events', 'Media production'] },
  { slug: 'real-estate-interior-design', label: 'Real estate & interiors', categories: ['Interior design', 'Property', 'Consultations'] },
  { slug: 'entertainment', label: 'Entertainment', categories: ['Experiences', 'Passes'] },
];
const PRICING = { FIXED: 'Fixed price', STARTING_FROM: 'From', QUOTE_REQUIRED: 'On quotation' };
const MODE: Record<Mode, string> = { AT_VENUE: 'At our location', AT_HOME: "At the customer's address", EITHER: 'Customer chooses' };

export function ServicesPage() {
  const offerings = useLoad(() => get<Offering[]>('/admin/services').then((r) => r.filter((o) => !o.name.startsWith('[DEV SAMPLE]'))));
  const [division, setDivision] = useState('all');
  const [editing, setEditing] = useState<Offering | 'new' | null>(null);
  const [photos, setPhotos] = useState<PhotoTarget | null>(null);
  const { run } = useAction();

  const trash = useTrash('service', offerings.reload);
  const rows = useMemo(() => offerings.data?.filter((o) => division === 'all' || o.division.slug === division), [offerings.data, division]);

  const update = (o: Offering, body: Record<string, unknown>, msg: string) =>
    run(async () => {
      await patch(`/admin/services/${o.id}`, body);
      await offerings.reload();
    }, msg);
  const publish = (o: Offering, live: boolean) =>
    run(async () => {
      await post('/admin/records/verification', { type: 'SERVICE_OFFERING', ids: [o.id], verification: live ? 'VERIFIED' : 'AWAITING_CONFIRMATION' });
      await offerings.reload();
    }, live ? `${o.name} is now in the app` : `${o.name} taken out of the app`);

  const setMany = (list: Offering[], isActive: boolean, clear: () => void) =>
    run(async () => {
      await Promise.all(list.map((o) => patch(`/admin/services/${o.id}`, { isActive })));
      clear();
      await offerings.reload();
    }, isActive ? 'Switched on' : 'Hidden from customers');

  const present = new Set((offerings.data ?? []).map((o) => o.division.slug));
  const columns: Column<Offering>[] = [
    { key: 'name', label: 'Service', title: true, value: (o) => o.name, cell: (o) => <div className="with-thumb">{o.imageUrl ? <img className="thumb" src={o.imageUrl} alt="" title="The photo customers see" /> : <div className="thumb" title="No photo" />}<div><strong>{o.name}</strong>{o.description && <div className="muted small clamp">{o.description}</div>}</div></div> },
    { key: 'group', label: 'Department', value: (o) => `${o.division.name} ${o.category ?? ''}`, cell: (o) => <span className="small">{o.division.name.replace(/^Nimpat /, '')}{o.category && <div className="muted">{o.category}</div>}</span> },
    { key: 'where', label: 'Where', value: (o) => MODE[o.serviceMode], cell: (o) => <span className="small">{MODE[o.serviceMode]}</span> },
    { key: 'price', label: 'Price', num: true, money: true, first: 'desc', value: (o) => (o.pricingType === 'QUOTE_REQUIRED' ? null : o.basePriceMinor), cell: (o) => (o.pricingType === 'QUOTE_REQUIRED' ? <span className="muted">On quotation</span> : <>{o.pricingType === 'STARTING_FROM' && <span className="muted small">from </span>}<InlinePrice minor={o.basePriceMinor ?? 0} onSave={(k) => update(o, { basePriceMinor: k }, `${o.name}: ${formatNaira(k)}`)} /></>) },
    { key: 'fee', label: 'Home visit fee', num: true, money: true, first: 'desc', value: (o) => (o.serviceMode === 'AT_VENUE' ? null : o.homeFeeMinor ?? 0), cell: (o) => (o.serviceMode === 'AT_VENUE' ? <span className="muted">—</span> : o.homeFeeMinor ? formatNaira(o.homeFeeMinor) : 'Free') },
    { key: 'app', label: 'In the app', value: (o) => (o.inApp?.live ? 'In the app' : `Hidden: ${o.inApp?.why ?? ''}`), cell: (o) => <InAppPill inApp={o.inApp} /> },
  ];
  return (
    <>
      <PageHead
        title="Services"
        subtitle="Lab tests, home visits, car hire, logistics, rentals and everything else customers can book. A new service shows in the app straight away."
        actions={<button className="btn primary" onClick={() => setEditing('new')}>+ Add service</button>}
      />
      <div className="toolbar"><Tabs value={division} onChange={setDivision} options={[{ value: 'all', label: 'All' }, ...DIVISIONS.filter((d) => present.has(d.slug)).map((d) => ({ value: d.slug, label: d.label }))]} /></div>
      <DataTable
        rows={rows}
        loading={offerings.loading}
        error={offerings.error}
        columns={columns}
        id={(o) => o.id}
        name={(o) => o.name}
        noun={['service', 'services']}
        empty="Nothing yet. Use “Add service” to list the first one."
        initialSort={{ key: 'group', dir: 'asc' }}
        search="Search services"
        exportName="nimpat-services"
        actions={(o) => {
          const live = !!o.inApp?.live;
          return <>
            <button className="btn sm" onClick={() => setEditing(o)}>Edit</button>
            <button className="btn sm" onClick={() => setPhotos({ owner: 'service', id: o.id })}>Photo</button>
            {!o.isActive ? <button className="btn sm" onClick={() => void update(o, { isActive: true }, `${o.name} is switched on`)}>Show</button>
              : o.verification !== 'VERIFIED' ? <button className="btn sm primary" onClick={() => void publish(o, true)}>Confirm</button>
              : live ? <button className="btn sm" onClick={() => void update(o, { isActive: false }, `${o.name} is hidden from customers`)}>Hide</button> : null}
          </>;
        }}
        bulk={(_, list, clear) => <><button className="btn sm" onClick={() => void setMany(list, true, clear)}>Show</button><button className="btn sm" onClick={() => void setMany(list, false, clear)}>Hide</button></>}
        onDelete={trash}
      />
      {photos && <PhotoManager {...photos} onClose={() => setPhotos(null)} onChanged={() => void offerings.reload()} />}
      {editing && <OfferingForm offering={editing === 'new' ? undefined : editing} initialDivision={division !== 'all' ? division : undefined} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void offerings.reload(); }} />}
    </>
  );
}

function OfferingForm({ offering, initialDivision, onClose, onSaved }: { offering?: Offering; initialDivision?: string; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const [division, setDivision] = useState(offering?.division.slug ?? initialDivision ?? DIVISIONS[0].slug);
  const [name, setName] = useState(offering?.name ?? '');
  const [description, setDescription] = useState(offering?.description ?? '');
  const [category, setCategory] = useState(offering?.category ?? '');
  const [mode, setMode] = useState<Mode>(offering?.serviceMode ?? 'AT_VENUE');
  const [pricingType, setPricingType] = useState<Offering['pricingType']>(offering?.pricingType ?? 'FIXED');
  const [price, setPrice] = useState<number | null>(offering?.basePriceMinor ?? null);
  const [deposit, setDeposit] = useState<number | null>(offering?.depositMinor ?? null);
  const [homeFee, setHomeFee] = useState<number | null>(offering?.homeFeeMinor ?? null);
  const [duration, setDuration] = useState(offering?.durationMinutes ? String(offering.durationMinutes) : '');
  const [order, setOrder] = useState(String(offering?.sortOrder ?? 0));
  const valid = name.trim().length >= 2 && (pricingType === 'QUOTE_REQUIRED' || price !== null) && (!duration || Number(duration) >= 5);
  const suggestions = DIVISIONS.find((d) => d.slug === division)?.categories ?? [];

  const save = () =>
    run(async () => {
      const body: Record<string, unknown> = {
        name: name.trim(), description: description.trim() || undefined, category: category.trim(), serviceMode: mode, pricingType,
        sortOrder: Number(order) || 0,
        ...(price !== null ? { basePriceMinor: price } : {}), ...(deposit !== null ? { depositMinor: deposit } : {}),
        ...(homeFee !== null ? { homeFeeMinor: homeFee } : {}), ...(duration ? { durationMinutes: Number(duration) } : {}),
      };
      if (offering) await patch(`/admin/services/${offering.id}`, body);
      else {
        const prefix = division.split('-').map((w) => w[0]).join('').toUpperCase();
        await post('/admin/services', { ...body, division, code: `${prefix}-${Date.now().toString(36).toUpperCase()}` });
      }
    }, 'Service saved').then((ok) => ok && onSaved());

  return (
    <Modal
      title={offering ? `Edit ${offering.name}` : 'Add service'}
      onClose={onClose}
      wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!valid || busy} onClick={() => void save()}>Save</button></>}
    >
      <div className="form-grid">
        {!offering && (
          <Field label="Department" full>
            <select value={division} onChange={(e) => setDivision(e.target.value)}>
              {DIVISIONS.map((d) => <option key={d.slug} value={d.slug}>{d.label}</option>)}
            </select>
          </Field>
        )}
        <Field label="Name" full><input value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Malaria test, Car hire with driver, Interstate haulage" /></Field>
        <Field label="Description" full><textarea value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label="Group" hint="Services with the same group sit together in the app">
          <input list="service-groups" value={category} onChange={(e) => setCategory(e.target.value)} placeholder={suggestions[0]} />
          <datalist id="service-groups">{suggestions.map((c) => <option key={c} value={c} />)}</datalist>
        </Field>
        <Field label="Where it happens">
          <select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
            {Object.entries(MODE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <Field label="Pricing">
          <select value={pricingType} onChange={(e) => setPricingType(e.target.value as Offering['pricingType'])}>
            {Object.entries(PRICING).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <Field label="Price (₦)"><MoneyInput value={price} onChange={setPrice} placeholder="—" /></Field>
        {mode !== 'AT_VENUE' && <Field label="Home visit fee (₦)" hint="Added to a fixed price when we go to the customer. Empty = free."><MoneyInput value={homeFee} onChange={setHomeFee} placeholder="—" /></Field>}
        <Field label="Deposit / caution fee (₦)" hint="Optional"><MoneyInput value={deposit} onChange={setDeposit} placeholder="—" /></Field>
        <Field label="Duration (minutes)" hint="Optional"><input inputMode="numeric" value={duration} onChange={(e) => setDuration(e.target.value.replace(/\D/g, ''))} placeholder="—" /></Field>
        <Field label="Order in the list" hint="Lower numbers come first"><input inputMode="numeric" value={order} onChange={(e) => setOrder(e.target.value.replace(/\D/g, ''))} /></Field>
      </div>
    </Modal>
  );
}
