import { lazy, StrictMode, Suspense, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell, Building2, CalendarCheck, CalendarClock, Car, ClipboardCheck, Clapperboard, Contact, Droplets, ExternalLink, History, Inbox, KeyRound, Landmark, LayoutDashboard, LogOut,
  Megaphone, Menu, Package, Pill, Search, Settings2, ShoppingBag, Sparkles, Trash2, Truck, Users, Wallet, type LucideIcon,
} from 'lucide-react';
import { AccessProvider, useAccess, type Check } from './access';
import { get, getSession, logout, post } from './api';
import { Field, Modal, ToastProvider, useAction } from './components/ui';
import { LoginPage } from './pages/Login';
import './theme.css';

// A tab left open during a release asks for a page file that no longer exists: reload once to get the new version.
window.addEventListener('vite:preloadError', () => {
  const last = Number(sessionStorage.getItem('nimpat-reloaded') ?? 0);
  if (Date.now() - last < 30_000) return;
  sessionStorage.setItem('nimpat-reloaded', String(Date.now()));
  location.reload();
});
// Each page is fetched when it is first opened, so the dashboard itself opens quickly.
const OverviewPage = lazy(() => import('./pages/Overview').then((m) => ({ default: m.OverviewPage })));
const ProductsPage = lazy(() => import('./pages/Products').then((m) => ({ default: m.ProductsPage })));
const StockPage = lazy(() => import('./pages/Stock').then((m) => ({ default: m.StockPage })));
const ApartmentsPage = lazy(() => import('./pages/Apartments').then((m) => ({ default: m.ApartmentsPage })));
const SpaPage = lazy(() => import('./pages/Spa').then((m) => ({ default: m.SpaPage })));
const VehiclesPage = lazy(() => import('./pages/Vehicles').then((m) => ({ default: m.VehiclesPage })));
const ServicesPage = lazy(() => import('./pages/Services').then((m) => ({ default: m.ServicesPage })));
const OrdersPage = lazy(() => import('./pages/Orders').then((m) => ({ default: m.OrdersPage })));
const ReservationsPage = lazy(() => import('./pages/Reservations').then((m) => ({ default: m.ReservationsPage })));
const BookingsPage = lazy(() => import('./pages/Bookings').then((m) => ({ default: m.BookingsPage })));
const DeliveryPage = lazy(() => import('./pages/Delivery').then((m) => ({ default: m.DeliveryPage })));
const PaymentsPage = lazy(() => import('./pages/Payments').then((m) => ({ default: m.PaymentsPage })));
const PaymentSettingsPage = lazy(() => import('./pages/PaymentSettings').then((m) => ({ default: m.PaymentSettingsPage })));
const DataCheckPage = lazy(() => import('./pages/DataCheck').then((m) => ({ default: m.DataCheckPage })));
const SetPasswordPage = lazy(() => import('./pages/SetPassword').then((m) => ({ default: m.SetPasswordPage })));
const DeletedPage = lazy(() => import('./pages/Deleted').then((m) => ({ default: m.DeletedPage })));
const StaffPage = lazy(() => import('./pages/Staff').then((m) => ({ default: m.StaffPage })));
const RequestsPage = lazy(() => import('./pages/Requests').then((m) => ({ default: m.RequestsPage })));
const CustomersPage = lazy(() => import('./pages/Customers').then((m) => ({ default: m.CustomersPage })));
const ActivityPage = lazy(() => import('./pages/Activity').then((m) => ({ default: m.ActivityPage })));
const HomePromosPage = lazy(() => import('./pages/HomePromos').then((m) => ({ default: m.HomePromosPage })));

function useSession() {
  const [session, setSession] = useState(getSession());
  useEffect(() => {
    const on = () => setSession(getSession());
    window.addEventListener('nimpat-session', on);
    window.addEventListener('storage', on);
    return () => {
      window.removeEventListener('nimpat-session', on);
      window.removeEventListener('storage', on);
    };
  }, []);
  return session;
}

// The last item says who sees the page: a permission, optionally limited to one division.
const NAV: { group: string; items: [string, string, LucideIcon, Check?][] }[] = [
  { group: '', items: [['/', 'Overview', LayoutDashboard]] },
  { group: 'Products', items: [
    ['/drinks', 'Water, Drinks & Wines', Droplets, { any: ['catalog:manage'], division: 'water-drinks-wines' }],
    ['/retail', 'Retail & Supplies', ShoppingBag, { any: ['catalog:manage'], division: 'retail-general-supplies' }],
    ['/pharmacy', 'Pharmacy', Pill, { any: ['catalog:manage'], division: 'pharmacy-laboratory' }],
    ['/stock', 'Stock', Package, { any: ['inventory:read', 'inventory:manage'], division: ['water-drinks-wines', 'retail-general-supplies', 'pharmacy-laboratory'] }],
    ['/delivery', 'Delivery fees', Truck, { any: ['deliveries:manage'], division: 'water-drinks-wines' }],
  ] },
  { group: 'Bookings & listings', items: [
    ['/apartments', 'Apartments', Building2, { any: ['listings:manage'], division: 'luxury-apartments' }],
    ['/spa', 'Spa & Wellness', Sparkles, { any: ['listings:manage'], division: 'spa-wellness' }],
    ['/vehicles', 'Automobiles', Car, { any: ['listings:manage'], division: 'automobiles' }],
    ['/services', 'Services', Clapperboard, { any: ['listings:manage'], division: ['spa-wellness', 'automobiles', 'transport-logistics', 'retail-general-supplies', 'media-events-rentals', 'real-estate-interior-design', 'entertainment', 'pharmacy-laboratory'] }],
  ] },
  { group: 'Customer app', items: [
    ['/home-promos', 'Home promos', Megaphone, { any: ['divisions:manage'] }],
  ] },
  { group: 'Customers', items: [
    ['/orders', 'Orders', Landmark, { any: ['orders:read'], division: ['water-drinks-wines', 'retail-general-supplies', 'pharmacy-laboratory'] }],
    ['/reservations', 'Reservations', CalendarCheck, { any: ['bookings:read'], division: 'luxury-apartments' }],
    ['/bookings', 'Bookings', CalendarClock, { any: ['bookings:read'] }],
    ['/requests', 'Customer requests', Inbox, { any: ['inquiries:manage', 'quotations:manage', 'logistics:manage', 'deliveries:manage'] }],
    ['/customers', 'Customers', Contact, { any: ['customers:read'] }],
  ] },
  { group: 'Finance', items: [
    ['/payments', 'Payments', Wallet, { any: ['payments:read', 'payments:verify', 'payments:configure', 'collections:record'] }],
    ['/payment-settings', 'Payment settings', Settings2, { any: ['payments:configure'] }],
  ] },
  { group: 'Team and data', items: [
    ['/staff', 'Staff and managers', Users, { any: ['staff:manage', 'roles:assign'] }],
    ['/data-check', 'Data confirmation', ClipboardCheck, { any: ['records:verify', 'reports:read'] }],
    ['/deleted', 'Recently deleted', Trash2, { any: ['orders:manage', 'bookings:manage', 'catalog:manage', 'listings:manage', 'inquiries:manage', 'quotations:manage', 'logistics:manage', 'deliveries:manage'] }],
    ['/activity', 'Activity log', History, { any: ['audit:read'] }],
  ] },
];

/** Payments reported by customers or staff, waiting for finance. */
function usePendingVerifications() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => get<{ meta: { total: number } }>('/admin/payments?status=AWAITING_VERIFICATION&pageSize=1').then((r) => alive && setCount(r.meta.total)).catch(() => undefined);
    void load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return count;
}

function ChangePassword({ onClose }: { onClose: () => void }) {
  const { run, busy } = useAction();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const save = () =>
    run(() => post('/auth/change-password', { currentPassword: current, newPassword: next }), 'Password changed. Please sign in again.').then((ok) => {
      if (ok) void logout();
    });
  return (
    <Modal title="Change password" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !current || next.length < 10} onClick={() => void save()}>Change password</button></>}>
      <Field label="Current password"><input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
      <Field label="New password" hint="At least 10 characters, with a letter and a number."><input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
    </Modal>
  );
}

const FIND: { to: string; label: string; check: Check }[] = [
  { to: '/orders', label: 'Orders', check: { any: ['orders:read'] } },
  { to: '/customers', label: 'Customers', check: { any: ['customers:read'] } },
  { to: '/payments', label: 'Payments', check: { any: ['payments:read'] } },
  { to: '/drinks', label: 'Water, drinks & wines', check: { any: ['catalog:manage'], division: 'water-drinks-wines' } },
  { to: '/retail', label: 'Retail & supplies', check: { any: ['catalog:manage'], division: 'retail-general-supplies' } },
  { to: '/pharmacy', label: 'Pharmacy', check: { any: ['catalog:manage'], division: 'pharmacy-laboratory' } },
];
/** One search box for the whole dashboard: type, then choose where to look. Press / to jump to it. */
function QuickSearch() {
  const navigate = useNavigate();
  const { can } = useAccess();
  const box = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const places = FIND.filter((f) => can(f.check));
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target as HTMLElement).closest('input, textarea, select')) { e.preventDefault(); box.current?.focus(); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  const go = (to?: string) => {
    if (!q.trim() || !to) return;
    navigate(`${to}?q=${encodeURIComponent(q.trim())}`);
    setOpen(false);
    box.current?.blur();
  };
  return (
    <form className="top-search" role="search" onSubmit={(e) => { e.preventDefault(); go(places[at]?.to); }}>
      <Search size={17} aria-hidden="true" />
      <input ref={box} aria-label="Search the dashboard" placeholder="Search orders, customers, products…" value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setAt(0); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setAt((at + 1) % places.length); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setAt((at - 1 + places.length) % places.length); }
          if (e.key === 'Escape') setOpen(false);
        }} />
      {open && q.trim() && (
        <div className="search-menu">
          {places.map((f, i) => <button type="button" key={f.to} className={i === at ? 'on' : ''} onMouseEnter={() => setAt(i)} onMouseDown={(e) => { e.preventDefault(); go(f.to); }}><span>“{q.trim()}”</span> in {f.label}</button>)}
        </div>
      )}
    </form>
  );
}

function Shell({ email }: { email: string }) {
  const { pathname, search } = useLocation();
  const [menu, setMenu] = useState(false);
  useEffect(() => { setMenu(false); window.scrollTo({ top: 0 }); }, [pathname]);
  const [changing, setChanging] = useState(false);
  const pending = usePendingVerifications();
  const { can } = useAccess();
  const nav = NAV.map((g) => ({ ...g, items: g.items.filter(([, , , check]) => !check || can(check)) })).filter((g) => g.items.length);
  return (
    <div className="frame">
      <header className="topbar">
        <button className="icon-btn menu-btn" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Menu size={19} /></button>
        <Link to="/" className="logo">
          <img src="/nimpat-one-logo.webp" alt="Nimpat One" style={{ height: 34, width: 'auto' }} />
          <div><span>Admin dashboard</span></div>
        </Link>
        <QuickSearch />
        <div className="top-actions">
          <a href={import.meta.env.VITE_APP_URL ?? 'http://localhost:3002'} target="_blank" rel="noopener" className="icon-btn" aria-label="Open the customer app" title="Open the customer app"><ExternalLink size={18} /></a>
          <Link to="/payments?queue=transfers" className="icon-btn" aria-label={`${pending} payments awaiting verification`} title="Payments awaiting verification">
            <Bell size={18} />
            {pending > 0 && <span className="badge">{pending}</span>}
          </Link>
          <button className="icon-btn" title="Change password" aria-label="Change password" onClick={() => setChanging(true)}><KeyRound size={18} /></button>
          <button className="icon-btn" title="Sign out" aria-label="Sign out" onClick={() => void logout()}><LogOut size={18} /></button>
          <span className="avatar" title={email}>{email.slice(0, 2)}</span>
        </div>
      </header>
      <div className="shell">
        {menu && <div className="menu-shade" onClick={() => setMenu(false)} />}
        <nav className={`sidebar${menu ? ' open' : ''}`} aria-label="Main">
          <div className="nav-title">Manage</div>
          {nav.map((g) => (
            <div key={g.group || 'top'}>
              {g.group && <div className="nav-group">{g.group}</div>}
              {g.items.map(([to, label, Icon]) => (
                <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                  <Icon size={17} aria-hidden="true" />
                  {label}
                  {to === '/payments' && pending > 0 && <span className="nav-count">{pending}</span>}
                </NavLink>
              ))}
            </div>
          ))}
          <div className="sidebar-foot" style={{ wordBreak: 'break-all' }}>{email}</div>
        </nav>
        <main className="main">
          <Suspense key={search} fallback={<div className="spinner">Loading…</div>}><Outlet /></Suspense>
          {changing && <ChangePassword onClose={() => setChanging(false)} />}
        </main>
      </div>
    </div>
  );
}

function App() {
  const session = useSession();
  const { pathname } = useLocation();
  if (pathname === '/reset-password') return <Suspense fallback={null}><SetPasswordPage /></Suspense>;
  if (!session) return <LoginPage />;
  return (
    <AccessProvider key={session.email}>
    <Routes>
      <Route element={<Shell email={session.email} />}>
        <Route index element={<OverviewPage />} />
        <Route path="drinks" element={<ProductsPage key="wdw" division="water-drinks-wines" title="Water, Drinks & Wines" />} />
        <Route path="retail" element={<ProductsPage key="rtl" division="retail-general-supplies" title="Retail & General Supplies" />} />
        <Route path="pharmacy" element={<ProductsPage key="phm" division="pharmacy-laboratory" title="Pharmacy" />} />
        <Route path="stock" element={<StockPage />} />
        <Route path="delivery" element={<DeliveryPage />} />
        <Route path="apartments" element={<ApartmentsPage />} />
        <Route path="spa" element={<SpaPage />} />
        <Route path="vehicles" element={<VehiclesPage />} />
        <Route path="services" element={<ServicesPage />} />
        <Route path="orders" element={<OrdersPage />} />
        <Route path="reservations" element={<ReservationsPage />} />
        <Route path="bookings" element={<BookingsPage />} />
        <Route path="payments" element={<PaymentsPage />} />
        <Route path="payment-settings" element={<PaymentSettingsPage />} />
        <Route path="staff" element={<StaffPage />} />
        <Route path="data-check" element={<DataCheckPage />} />
        <Route path="requests" element={<RequestsPage />} />
        <Route path="customers" element={<CustomersPage />} />
        <Route path="home-promos" element={<HomePromosPage />} />
        <Route path="deleted" element={<DeletedPage />} />
        <Route path="activity" element={<ActivityPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
    </AccessProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ToastProvider>
  </StrictMode>,
);
