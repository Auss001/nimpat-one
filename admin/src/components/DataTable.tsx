import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { useToast } from './ui';

export type Dir = 'asc' | 'desc';
export interface Sort { key: string; dir: Dir }
type Value = string | number | null | undefined;

export interface Column<T> {
  key: string;
  label: string;
  /** What the column sorts, searches and exports by. */
  value?: (row: T) => Value;
  cell?: (row: T) => ReactNode;
  num?: boolean;
  /** The value is kobo: exported as naira. */
  money?: boolean;
  /** Dates and amounts usually start with the largest. */
  first?: Dir;
  sortable?: boolean;
  /** The line that names the row; on phones it is the card's title. */
  title?: boolean;
}

const compare = (a: Value, b: Value) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' }));
/** Sorts by a value; rows without one always go last, whichever way the list is sorted. */
export function sortRows<T>(rows: T[], value: ((row: T) => Value) | undefined, dir: Dir): T[] {
  if (!value) return rows;
  const blank = (v: Value) => v === null || v === undefined || v === '';
  return rows.map((row) => ({ row, v: value(row) })).sort((a, b) => (blank(a.v) || blank(b.v) ? Number(blank(a.v)) - Number(blank(b.v)) : compare(a.v, b.v) * (dir === 'asc' ? 1 : -1))).map((x) => x.row);
}

/** A column heading: click to sort, click again for the other way. */
export function SortTh({ label, k, sort, onSort, num, first = 'asc' }: { label: string; k: string; sort: Sort; onSort: (s: Sort) => void; num?: boolean; first?: Dir }) {
  const on = sort.key === k;
  return (
    <th className={num ? 'num' : undefined} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button className={`sort-head${on ? ' on' : ''}`} title={`Sort by ${label.toLowerCase()}`} onClick={() => onSort({ key: k, dir: on ? (sort.dir === 'asc' ? 'desc' : 'asc') : first })}>
        {label}<span aria-hidden="true">{on ? (sort.dir === 'asc' ? '↑' : '↓') : '↕'}</span>
      </button>
    </th>
  );
}

/** A tick box that can also show "some of them". */
export function Check({ checked, some, label, onChange, disabled }: { checked: boolean; some?: boolean; label: string; onChange: () => void; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!some && !checked; }, [some, checked]);
  return <input ref={ref} type="checkbox" className="row-check" aria-label={label} checked={checked} disabled={disabled} onChange={onChange} />;
}

/** The bar that appears at the foot of the screen while something is ticked. */
export function SelectionBar({ count, children, onClear, label }: { count: number; children: ReactNode; onClear: () => void; label: string }) {
  if (!count) return null;
  return (
    <div className="select-bar" role="region" aria-label={label}>
      <strong>{count.toLocaleString('en-NG')} selected</strong>
      {children}
      <button className="btn sm link" onClick={onClear}>Clear</button>
    </div>
  );
}

export function Pager({ page, pages, onPage, from, to, total, noun }: { page: number; pages: number; onPage: (n: number) => void; from: number; to: number; total: number; noun: string }) {
  return (
    <div className="pager">
      <span>{total ? `${from.toLocaleString('en-NG')}–${to.toLocaleString('en-NG')} of ${total.toLocaleString('en-NG')} ${noun}` : `No ${noun}`}</span>
      {pages > 1 && (
        <span className="pager-buttons">
          <button className="btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
          <span>Page {page} of {pages}</span>
          <button className="btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
        </span>
      )}
    </div>
  );
}

/** Saves rows as a spreadsheet file. Text that a spreadsheet would run as a formula is kept as text. */
export function saveCsv(name: string, head: string[], rows: Value[][]) {
  const safe = (v: Value) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=@\t\r]/.test(s) || /^[+-](?![\d\s().-]*$)/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const url = URL.createObjectURL(new Blob(['﻿' + [head, ...rows].map((r) => r.map(safe).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** For long lists the server sorts, searches and pages; otherwise everything happens in the browser. */
export interface ServerList {
  total: number;
  page: number;
  pages: number;
  pageSize: number;
  onPage: (n: number) => void;
  sort: Sort;
  onSort: (s: Sort) => void;
  search?: string;
  onSearch?: (q: string) => void;
}

export interface TableProps<T> {
  rows: T[] | null | undefined;
  columns: Column<T>[];
  id: (row: T) => string;
  /** Names the row for its tick box and buttons. */
  name: (row: T) => string;
  noun: [string, string];
  empty: string;
  loading?: boolean;
  error?: string | null;
  initialSort?: Sort;
  /** Text in the search box; leave out to hide it. */
  search?: string;
  filters?: ReactNode;
  actions?: (row: T) => ReactNode;
  /** Buttons for the ticked rows. */
  bulk?: (ids: string[], rows: T[], clear: () => void) => ReactNode;
  /** Deletes rows. `all` means everything the filters match, not only the ticked page. */
  onDelete?: (ids: string[], what: string, all: boolean) => Promise<unknown> | void;
  exportName: string;
  /** Server lists: how to get every matching row, or download it. */
  onExport?: () => Promise<unknown>;
  server?: ServerList;
  select?: boolean;
  hideExport?: boolean;
  pageSize?: number;
  /** When this changes (a filter or tab), ticks are cleared and the list starts from page one. */
  scope?: string;
}

export function DataTable<T>(p: TableProps<T>) {
  const { columns, id, server } = p;
  const toast = useToast();
  const select = p.select !== false;
  const [ownSort, setOwnSort] = useState<Sort>(p.initialSort ?? { key: '', dir: 'asc' });
  const [ownPage, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Map<string, T>>(new Map());
  const [everything, setEverything] = useState(false);
  const sort = server?.sort ?? ownSort;
  const size = server?.pageSize ?? p.pageSize ?? 50;
  const clear = () => { setPicked(new Map()); setEverything(false); };
  useEffect(() => { setPicked(new Map()); setEverything(false); setPage(1); }, [p.scope, server?.search]);
  // Deleting the last rows of the last page steps back to the page before.
  useEffect(() => { if (server && server.total > 0 && server.page > server.pages) server.onPage(server.pages); }, [server]);

  const matching = useMemo(() => {
    const rows = p.rows ?? [];
    if (server) return rows;
    const term = q.trim().toLowerCase();
    const found = term ? rows.filter((r) => columns.some((c) => String(c.value?.(r) ?? '').toLowerCase().includes(term))) : rows;
    return sortRows(found, columns.find((c) => c.key === sort.key)?.value, sort.dir);
  }, [p.rows, server, q, columns, sort.key, sort.dir]);

  const total = server?.total ?? matching.length;
  const pages = server?.pages ?? Math.max(1, Math.ceil(total / size));
  const page = server?.page ?? Math.min(ownPage, pages);
  const shown = server ? matching : matching.slice((page - 1) * size, page * size);

  // Only what is still in the list can stay ticked; on a server list, ticks carry over from page to page.
  const chosen = useMemo(() => (server ? [...picked.values()] : matching.filter((r) => picked.has(id(r)))), [server, matching, picked, id]);
  const ids = chosen.map(id);
  const count = everything ? total : ids.length;
  const pageOn = shown.length > 0 && shown.every((r) => everything || picked.has(id(r)));
  const what = (n: number) => `${n.toLocaleString('en-NG')} ${n === 1 ? p.noun[0] : p.noun[1]}`;
  const toggle = (r: T) => { setEverything(false); setPicked((s) => { const n = new Map(s); if (!n.delete(id(r))) n.set(id(r), r); return n; }); };
  const togglePage = () => { setEverything(false); setPicked((s) => { const n = new Map(s); shown.forEach((r) => { if (pageOn) n.delete(id(r)); else n.set(id(r), r); }); return n; }); };
  const setSort = (s: Sort) => { if (server) server.onSort(s); else { setOwnSort(s); setPage(1); } };

  const exportRows = (rows: T[]) => {
    const cols = columns.filter((c) => c.value);
    saveCsv(p.exportName, cols.map((c) => (c.money ? `${c.label} (naira)` : c.label)), rows.map((r) => cols.map((c) => { const v = c.value!(r); return c.money && typeof v === 'number' ? v / 100 : v; })));
  };
  const doExport = async () => {
    try {
      if (chosen.length && !everything) exportRows(chosen);
      else if (p.onExport) await p.onExport();
      else exportRows(matching);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const remove = async (list: string[], label: string, all = false) => { await p.onDelete?.(list, label, all); clear(); };
  const sortable = columns.filter((c) => c.sortable ?? !!c.value);
  const span = columns.length + (select ? 1 : 0) + (p.actions || p.onDelete ? 1 : 0);

  return (
    <>
      <div className="toolbar">
        {p.search && <input className="search" type="search" aria-label={p.search} placeholder={p.search} value={server?.onSearch ? server.search ?? '' : q} onChange={(e) => { if (server?.onSearch) server.onSearch(e.target.value); else { setQ(e.target.value); setPage(1); } }} />}
        {p.filters}
        <select className="sort-select" aria-label="Sort" value={`${sort.key}:${sort.dir}`} onChange={(e) => { const [key, dir] = e.target.value.split(':'); setSort({ key, dir: dir as Dir }); }}>
          {!sortable.some((c) => c.key === sort.key) && <option value={`${sort.key}:${sort.dir}`}>Sort by…</option>}
          {sortable.flatMap((c) => [<option key={`${c.key}a`} value={`${c.key}:asc`}>{c.label} ↑</option>, <option key={`${c.key}d`} value={`${c.key}:desc`}>{c.label} ↓</option>])}
        </select>
        <span className="toolbar-gap" />
        {!p.hideExport && <button className="btn sm" disabled={!total} onClick={() => void doExport()}><Download size={14} aria-hidden="true" /> Export</button>}
      </div>
      {p.error && <div className="banner error">{p.error}</div>}
      <div className={`card table-wrap dt${p.loading && p.rows ? ' busy' : ''}`}>
        <table>
          <thead>
            <tr>
              {select && <th className="tick"><Check checked={pageOn} some={count > 0} label={`Select all ${p.noun[1]} on this page`} onChange={togglePage} /></th>}
              {columns.map((c) => ((c.sortable ?? !!c.value) ? <SortTh key={c.key} k={c.key} label={c.label} num={c.num} first={c.first} sort={sort} onSort={setSort} /> : <th key={c.key} className={c.num ? 'num' : undefined}>{c.label}</th>))}
              {(p.actions || p.onDelete) && <th aria-label="Actions" />}
            </tr>
          </thead>
          <tbody>
            {!p.rows && !p.error && Array.from({ length: 6 }, (_, i) => <tr key={i} className="skeleton"><td colSpan={span}><span /></td></tr>)}
            {p.rows && shown.length === 0 && <tr><td colSpan={span} className="empty">{q.trim() || server?.search ? 'Nothing matches your search.' : p.empty}</td></tr>}
            {shown.map((r) => {
              const k = id(r);
              const on = everything || picked.has(k);
              return (
                <tr key={k} className={on ? 'on' : undefined}>
                  {select && <td className="tick"><Check checked={on} label={`Select ${p.name(r)}`} onChange={() => toggle(r)} /></td>}
                  {columns.map((c) => <td key={c.key} data-label={c.label} className={[c.num && 'num', c.title && 'title'].filter(Boolean).join(' ') || undefined}><div>{c.cell ? c.cell(r) : c.value?.(r) ?? '—'}</div></td>)}
                  {(p.actions || p.onDelete) && (
                    <td className="acts"><div className="row-actions">
                      {p.actions?.(r)}
                      {p.onDelete && <button className="icon-del" title="Delete" aria-label={`Delete ${p.name(r)}`} onClick={() => void remove([k], p.name(r))}><Trash2 size={15} aria-hidden="true" /></button>}
                    </div></td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {p.rows && <Pager page={page} pages={pages} onPage={server?.onPage ?? setPage} from={(page - 1) * size + 1} to={Math.min(total, page * size)} total={total} noun={p.noun[1]} />}
      </div>
      {select && (
        <SelectionBar count={count} onClear={clear} label={`Actions for ${p.noun[1]}`}>
          {!everything && pageOn && total > count && <button className="btn sm link" onClick={() => (server ? setEverything(true) : setPicked(new Map(matching.map((r) => [id(r), r]))))}>Select all {total.toLocaleString('en-NG')}</button>}
          {!everything && p.bulk?.(ids, chosen, clear)}
          <button className="btn sm" onClick={() => void doExport()}>Export</button>
          {p.onDelete && <button className="btn sm danger" onClick={() => void remove(ids, what(count), everything)}>Delete {what(count)}</button>}
        </SelectionBar>
      )}
    </>
  );
}

/** Sort, page and search for a list the server pages. Changing what is asked for goes back to page one. */
export function useServerList(initial: Sort, startSearch = '') {
  const [sort, setSort] = useState(initial);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(startSearch);
  const [q, setQ] = useState(startSearch);
  useEffect(() => { setSearch(startSearch); setQ(startSearch.trim()); setPage(1); }, [startSearch]);
  useEffect(() => {
    const t = setTimeout(() => setQ((old) => { if (old !== search.trim()) setPage(1); return search.trim(); }), 300);
    return () => clearTimeout(t);
  }, [search]);
  const query = `page=${page}&sort=${sort.key}&dir=${sort.dir}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  const bind = (meta: { total: number; totalPages: number } | undefined, pageSize: number): ServerList => ({ total: meta?.total ?? 0, pages: Math.max(1, meta?.totalPages ?? 1), page, pageSize, onPage: setPage, sort, onSort: (s) => { setSort(s); setPage(1); }, search, onSearch: setSearch });
  return { query, q, page, setPage, bind };
}
