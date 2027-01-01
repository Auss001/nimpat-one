import { useMemo, useState } from 'react';
import { get, patch, post } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import { useTrash } from '../components/trash';
import { PhotoManager, type PhotoTarget } from '../components/PhotoManager';
import { Field, InlinePrice, Modal, MoneyInput, PageHead, StatusPill, Tabs, useAction, useLoad, InAppPill, type InApp } from '../components/ui';
import { formatNaira, slugify } from '../money';

interface Treatment {
  /** Whether customers can see it right now, worked out by the server with the app's own rules. */
  inApp?: InApp;
  id: string;
  name: string;
  slug: string;
  category: string | null;
  description: string | null;
  durationMinutes: number;
  priceMinor: number;
  depositMinor: number;
  homeService: boolean;
  homeFeeMinor: number | null;
  isActive: boolean;
  imageUrl: string | null;
  _count: { practitioners: number };
}
interface Therapist {
  id: string;
  displayName: string;
  bio: string | null;
  isActive: boolean;
  treatments: { treatmentId: string }[];
}

export function SpaPage() {
  const [tab, setTab] = useState<'menu' | 'therapists'>('menu');
  const treatments = useLoad(() => get<Treatment[]>('/admin/spa/treatments').then((r) => r.filter((t) => !t.name.startsWith('[DEV SAMPLE]'))));
  const therapists = useLoad(() => get<Therapist[]>('/admin/spa/practitioners').then((r) => r.filter((t) => !t.displayName.startsWith('[DEV SAMPLE]'))));
  const activeTherapists = (therapists.data ?? []).filter((t) => t.isActive);

  return (
    <>
      <PageHead
        title="Spa & Wellness"
        subtitle="Service menu, prices and the therapists who can perform each treatment."
        actions={<Tabs value={tab} onChange={setTab} options={[{ value: 'menu', label: 'Service menu' }, { value: 'therapists', label: 'Therapists' }]} />}
      />
      {therapists.data && activeTherapists.length === 0 && (
        <div className="banner warn">
          No active therapists yet, so customers cannot book online. Add therapists on the <strong>Therapists</strong> tab and choose what they offer.
        </div>
      )}
      {tab === 'menu' ? (
        <Menu treatments={treatments} />
      ) : (
        <Therapists therapists={therapists} treatments={treatments.data ?? []} onChanged={() => void treatments.reload()} />
      )}
    </>
  );
}

function Menu({ treatments }: { treatments: ReturnType<typeof useLoad<Treatment[]>> }) {
  const [editing, setEditing] = useState<Treatment | 'new' | null>(null);
  const [photos, setPhotos] = useState<PhotoTarget | null>(null);
  const [category, setCategory] = useState('');
  const { run } = useAction();
  const trash = useTrash('treatment', treatments.reload);
  const categories = useMemo(() => [...new Set((treatments.data ?? []).map((t) => t.category).filter(Boolean) as string[])].sort(), [treatments.data]);
  const rows = useMemo(() => treatments.data?.filter((t) => !category || t.category === category), [treatments.data, category]);

  const update = (t: Treatment, body: Partial<Treatment>, msg: string) =>
    run(async () => {
      await patch(`/admin/spa/treatments/${t.id}`, body);
      await treatments.reload();
    }, msg);
  const showAll = (list: Treatment[], isActive: boolean, clear: () => void) =>
    run(async () => {
      await Promise.all(list.map((t) => patch(`/admin/spa/treatments/${t.id}`, { isActive })));
      clear();
      await treatments.reload();
    }, isActive ? 'Showing on the menu' : 'Hidden from the menu');

  const columns: Column<Treatment>[] = [
    { key: 'name', label: 'Treatment', title: true, value: (t) => t.name, cell: (t) => <div className="with-thumb">{t.imageUrl ? <img className="thumb" src={t.imageUrl} alt="" title="The photo customers see" /> : <div className="thumb" title="No photo" />}<strong>{t.name}</strong></div> },
    { key: 'category', label: 'Group', value: (t) => t.category, cell: (t) => <span className="small">{t.category ?? 'Other'}</span> },
    { key: 'duration', label: 'Duration', num: true, value: (t) => t.durationMinutes, cell: (t) => `${t.durationMinutes} min` },
    { key: 'price', label: 'Price', num: true, money: true, first: 'desc', value: (t) => t.priceMinor, cell: (t) => <InlinePrice minor={t.priceMinor} onSave={(k) => update(t, { priceMinor: k }, `${t.name}: ${formatNaira(k)}`)} /> },
    { key: 'deposit', label: 'Online deposit', num: true, money: true, first: 'desc', value: (t) => t.depositMinor, cell: (t) => (t.depositMinor ? formatNaira(t.depositMinor) : <span className="muted">Pay at spa</span>) },
    { key: 'home', label: 'At home', first: 'desc', value: (t) => (t.homeService ? 1 : 0), cell: (t) => (
      <label className="switch-row small">
        <input type="checkbox" checked={t.homeService} onChange={(e) => void update(t, { homeService: e.target.checked }, e.target.checked ? `${t.name} can now be booked at home` : `${t.name}: spa only`)} />
        {t.homeService ? (t.homeFeeMinor ? `+${formatNaira(t.homeFeeMinor)}` : 'Yes, no fee') : 'No'}
      </label>
    ) },
    { key: 'therapists', label: 'Therapists', num: true, first: 'desc', value: (t) => t._count.practitioners },
    { key: 'app', label: 'In the app', value: (t) => (t.inApp?.live ? 'In the app' : `Hidden: ${t.inApp?.why ?? ''}`), cell: (t) => <InAppPill inApp={t.inApp} /> },
  ];

  return (
    <>
      <DataTable
        rows={rows}
        loading={treatments.loading}
        error={treatments.error}
        columns={columns}
        id={(t) => t.id}
        name={(t) => t.name}
        noun={['treatment', 'treatments']}
        empty="No treatments here."
        initialSort={{ key: 'category', dir: 'asc' }}
        search="Search treatments"
        filters={<><select aria-label="Group" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">All groups</option>{categories.map((x) => <option key={x}>{x}</option>)}</select><button className="btn primary" onClick={() => setEditing('new')}>+ Add treatment</button></>}
        exportName="nimpat-spa-menu"
        actions={(t) => <>
          <button className="btn sm" onClick={() => setEditing(t)}>Edit</button>
          <button className="btn sm" onClick={() => setPhotos({ owner: 'spa', id: t.id })}>Photo</button>
          <button className="btn sm" onClick={() => void update(t, { isActive: !t.isActive }, t.isActive ? `${t.name} is hidden from customers` : `${t.name} is back on the menu`)}>{t.isActive ? 'Hide' : 'Show'}</button>
        </>}
        bulk={(_, list, clear) => <><button className="btn sm" onClick={() => void showAll(list, true, clear)}>Show</button><button className="btn sm" onClick={() => void showAll(list, false, clear)}>Hide</button></>}
        onDelete={trash}
      />
      {photos && <PhotoManager {...photos} onClose={() => setPhotos(null)} onChanged={() => void treatments.reload()} />}
      {editing && (
        <TreatmentForm
          treatment={editing === 'new' ? undefined : editing}
          categories={categories}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void treatments.reload(); }}
        />
      )}
    </>
  );
}

function TreatmentForm({ treatment, categories, onClose, onSaved }: { treatment?: Treatment; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const [name, setName] = useState(treatment?.name ?? '');
  const [category, setCategory] = useState(treatment?.category ?? categories[0] ?? '');
  const [description, setDescription] = useState(treatment?.description ?? '');
  const [duration, setDuration] = useState(String(treatment?.durationMinutes ?? 60));
  const [price, setPrice] = useState<number | null>(treatment?.priceMinor ?? null);
  const [deposit, setDeposit] = useState<number | null>(treatment?.depositMinor ?? 0);
  const [home, setHome] = useState(treatment?.homeService ?? false);
  const [homeFee, setHomeFee] = useState<number | null>(treatment?.homeFeeMinor ?? null);
  const valid = name.trim().length >= 2 && Number(duration) >= 15 && price !== null && deposit !== null && deposit <= price;

  const save = () =>
    run(async () => {
      const body = { name: name.trim(), category: category.trim() || undefined, description: description.trim() || undefined, durationMinutes: Number(duration), priceMinor: price, depositMinor: deposit, homeService: home, ...(homeFee !== null ? { homeFeeMinor: homeFee } : {}) };
      if (treatment) await patch(`/admin/spa/treatments/${treatment.id}`, body);
      else await post('/admin/spa/treatments', { ...body, slug: `${slugify(name)}-${Date.now().toString(36)}` });
    }, 'Treatment saved').then((ok) => ok && onSaved());

  return (
    <Modal
      title={treatment ? `Edit ${treatment.name}` : 'Add treatment'}
      onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!valid || busy} onClick={() => void save()}>Save</button></>}
    >
      <div className="form-grid">
        <Field label="Treatment name" full><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Category">
          <input list="spa-categories" value={category} onChange={(e) => setCategory(e.target.value)} />
          <datalist id="spa-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
        </Field>
        <Field label="Duration (minutes)"><input inputMode="numeric" value={duration} onChange={(e) => setDuration(e.target.value.replace(/\D/g, ''))} /></Field>
        <Field label="Price (₦)"><MoneyInput value={price} onChange={setPrice} /></Field>
        <Field label="Online deposit (₦)" hint="0 = customer pays at the spa"><MoneyInput value={deposit} onChange={setDeposit} /></Field>
        <Field label="Home service" hint="A therapist goes to the customer's address">
          <select value={home ? 'yes' : 'no'} onChange={(e) => setHome(e.target.value === 'yes')}>
            <option value="no">At the spa only</option>
            <option value="yes">Also at the customer's home</option>
          </select>
        </Field>
        {home && <Field label="Home visit fee (₦)" hint="Added to the price. Empty = free."><MoneyInput value={homeFee} onChange={setHomeFee} placeholder="—" /></Field>}
        <Field label="Description" full><textarea value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

const THERAPISTS: Column<Therapist>[] = [
  { key: 'name', label: 'Therapist', title: true, value: (t) => t.displayName, cell: (t) => <><strong>{t.displayName}</strong>{t.bio && <div className="muted small">{t.bio}</div>}</> },
  { key: 'treatments', label: 'Treatments offered', num: true, first: 'desc', value: (t) => t.treatments.length },
  { key: 'status', label: 'Status', value: (t) => (t.isActive ? 'ACTIVE' : 'INACTIVE'), cell: (t) => <StatusPill status={t.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
];

function Therapists({ therapists, treatments, onChanged }: { therapists: ReturnType<typeof useLoad<Therapist[]>>; treatments: Treatment[]; onChanged: () => void }) {
  const [editing, setEditing] = useState<Therapist | 'new' | null>(null);
  const { run } = useAction();
  const trash = useTrash('therapist', async () => { await therapists.reload(); onChanged(); });
  const toggle = (t: Therapist) =>
    run(async () => {
      await patch(`/admin/spa/practitioners/${t.id}`, { isActive: !t.isActive });
      await therapists.reload();
    }, t.isActive ? `${t.displayName} switched off` : `${t.displayName} is available again`);

  return (
    <>
      <DataTable
        rows={therapists.data}
        loading={therapists.loading}
        error={therapists.error}
        columns={THERAPISTS}
        id={(t) => t.id}
        name={(t) => t.displayName}
        noun={['therapist', 'therapists']}
        empty="No therapists yet."
        initialSort={{ key: 'name', dir: 'asc' }}
        search="Search therapists"
        filters={<button className="btn primary" onClick={() => setEditing('new')}>+ Add therapist</button>}
        exportName="nimpat-therapists"
        actions={(t) => <>
          <button className="btn sm" onClick={() => setEditing(t)}>Edit</button>
          <button className="btn sm" onClick={() => void toggle(t)}>{t.isActive ? 'Switch off' : 'Switch on'}</button>
        </>}
        onDelete={trash}
      />
      {editing && (
        <TherapistForm
          therapist={editing === 'new' ? undefined : editing}
          treatments={treatments.filter((t) => t.isActive)}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void therapists.reload(); onChanged(); }}
        />
      )}
    </>
  );
}

function TherapistForm({ therapist, treatments, onClose, onSaved }: { therapist?: Therapist; treatments: Treatment[]; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const [name, setName] = useState(therapist?.displayName ?? '');
  const [bio, setBio] = useState(therapist?.bio ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set(therapist?.treatments.map((t) => t.treatmentId) ?? []));
  const byCat = useMemo(() => {
    const m = new Map<string, Treatment[]>();
    for (const t of treatments) m.set(t.category ?? 'Other', [...(m.get(t.category ?? 'Other') ?? []), t]);
    return [...m.entries()];
  }, [treatments]);
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleCat = (list: Treatment[], on: boolean) => setSelected((s) => { const n = new Set(s); list.forEach((t) => (on ? n.add(t.id) : n.delete(t.id))); return n; });
  const valid = name.trim().length >= 2;

  const save = () =>
    run(async () => {
      const body = { displayName: name.trim(), bio: bio.trim() || undefined, treatmentIds: [...selected] };
      if (therapist) await patch(`/admin/spa/practitioners/${therapist.id}`, body);
      else await post('/admin/spa/practitioners', body);
    }, 'Therapist saved').then((ok) => ok && onSaved());

  return (
    <Modal
      title={therapist ? `Edit ${therapist.displayName}` : 'Add therapist'}
      onClose={onClose}
      wide
      footer={<><span className="muted small" style={{ marginRight: 'auto' }}>{selected.size} treatments selected</span><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!valid || busy} onClick={() => void save()}>Save</button></>}
    >
      <div className="form-grid">
        <Field label="Name shown to customers"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Short bio (optional)"><input value={bio} onChange={(e) => setBio(e.target.value)} /></Field>
      </div>
      <div>
        <h3 style={{ marginBottom: 6 }}>Treatments this therapist performs</h3>
        {byCat.map(([cat, list]) => {
          const all = list.every((t) => selected.has(t.id));
          return (
            <div key={cat} style={{ marginBottom: 10 }}>
              <label className="check" style={{ fontWeight: 650 }}>
                <input type="checkbox" checked={all} onChange={(e) => toggleCat(list, e.target.checked)} /> {cat}
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '2px 12px', paddingLeft: 24 }}>
                {list.map((t) => (
                  <label key={t.id} className="check small"><input type="checkbox" checked={selected.has(t.id)} onChange={() => toggle(t.id)} /> {t.name}</label>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
