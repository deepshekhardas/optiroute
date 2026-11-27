import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ClipboardList, MapPin, Package, Plus, Search, Truck } from "lucide-react";
import type { FormEvent } from "react";
import { orderPageSize } from "./orders-page.mjs";

export const statusLabels = {
  queued: "Awaiting assignment",
  assigned: "Assigned",
  in_transit: "In transit",
  delivered: "Delivered",
  cancelled: "Cancelled",
};
export type OrderStatus = keyof typeof statusLabels;
export type Order = { id: string; client: string; address: string; status: OrderStatus; volume: number; driver: string | null; version: number };
export type Driver = { id: string; name: string; capacity: number };
export type Draft = { client: string; address: string; volume: number | "" };
export type DriverDraft = { name: string; capacity: number | "" };
export type AuditEvent = { id: number; actor: string; action: string; entity: string; detail: string; at: string };
export type StatusFilter = "all" | OrderStatus;

const eventLabels: Record<string, string> = {
  "tenant.created": "Workspace created",
  "driver.created": "Driver registered",
  "order.created": "Order created",
  "order.assigned": "Driver assigned to order",
  "order.status_changed": "Order status changed",
  "invite.created": "Invitation created",
  "invite.accepted": "Invitation accepted",
  "invite.revoked": "Invitation revoked",
  "member.role_changed": "Member role updated",
  "member.removed": "Workspace access revoked",
};

export function EmptyState({ title, children, kind = "orders" }: {
  title: string; children: React.ReactNode; kind?: "orders" | "drivers" | "audit";
}) {
  const Icon = kind === "drivers" ? Truck : kind === "audit" ? ClipboardList : Package;
  return <div className="empty-state"><div className="empty-icon"><Icon size={23} aria-hidden /></div><h3>{title}</h3><p>{children}</p></div>;
}

export function DispatchSummary({ orders, loading, status, onFilter, onOpen }: {
  orders: Order[]; loading: boolean; status: StatusFilter; onFilter: (status: StatusFilter) => void; onOpen?: () => void;
}) {
  const statuses = (["queued", "assigned", "in_transit", "delivered"] as const);
  return (
    <section className="dispatch-overview" aria-label="Order statuses on this page" aria-busy={loading}>
      <div className="overview-title">
        <div><h2>Dispatch overview</h2><p>Status counts for the current page</p></div>
        {onOpen && <button className="button overview-button" type="button" onClick={onOpen}><Plus size={17} aria-hidden /> New order</button>}
      </div>
      <div className="status-grid">
        {statuses.map((item) => (
          <button key={item} type="button" disabled={loading} className={`status-metric ${item}`} aria-pressed={item === status}
            onClick={() => onFilter(item === status ? "all" : item)}>
            <span><i aria-hidden />{statusLabels[item]}</span>
            <strong>{loading ? "—" : orders.filter((order) => order.status === item).length}</strong>
          </button>
        ))}
      </div>
    </section>
  );
}

export function OrderComposer({ draft, busy, onChange, onSubmit, onCancel }: {
  draft: Draft; busy: boolean; onChange: (draft: Draft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void; onCancel: () => void;
}) {
  return (
    <section className="panel composer" aria-labelledby="new-order-title">
      <div className="section-heading"><div><h2 id="new-order-title">New order</h2><p>Add delivery details. The order will enter the dispatch queue.</p></div></div>
      <form className="form-row order-form" onSubmit={onSubmit}>
        <label>Client<input autoFocus required maxLength={100} value={draft.client} disabled={busy} placeholder="Client or company name"
          onChange={(event) => onChange({ ...draft, client: event.target.value })} /></label>
        <label>Delivery address<input required maxLength={300} value={draft.address} disabled={busy} placeholder="Street address or depot"
          onChange={(event) => onChange({ ...draft, address: event.target.value })} /></label>
        <label>Load units<input required type="number" min="0.01" max="1000000" step="0.01" value={draft.volume} disabled={busy}
          onChange={(event) => onChange({ ...draft, volume: event.target.value ? event.target.valueAsNumber : "" })} /></label>
        <div className="access-actions">
          <button className="button" type="submit" disabled={busy}>Create order</button>
          <button className="secondary" type="button" disabled={busy} onClick={onCancel}>Close</button>
        </div>
      </form>
    </section>
  );
}

export function OrderBoard({
  orders, visible, drivers, loading, unavailable, busy, canWrite, search, filter, offset, hasNext,
  onSearch, onFilter, onPage, onAssign, onTransition, onInspect,
}: {
  orders: Order[]; visible: Order[]; drivers: Driver[]; loading: boolean; unavailable: boolean;
  busy: boolean; canWrite: boolean; search: string; filter: StatusFilter; offset: number; hasNext: boolean;
  onSearch: (text: string) => void; onFilter: (status: StatusFilter) => void; onPage: (offset: number) => void;
  onAssign: (order: Order, id: string) => void; onTransition: (order: Order, status: OrderStatus) => void;
  onInspect: (order: Order, trigger: HTMLButtonElement) => void;
}) {
  const hasFilters = Boolean(search || filter !== "all");
  return (
    <section className="panel orders-panel" aria-labelledby="orders-heading" aria-busy={loading || busy}>
      <div className="section-heading">
        <div><h2 id="orders-heading">Delivery orders</h2><p>Open a delivery to see its activity and manage the next handoff.</p></div>
        {!loading && !unavailable && <span className="neutral-chip">{visible.length} {visible.length === 1 ? "order" : "orders"} shown</span>}
      </div>
      <div className="toolbar">
        <label className="search-label" htmlFor="order-search"><span className="sr-only">Search orders on this page</span>
          <Search size={17} aria-hidden /><input id="order-search" type="search" value={search} onChange={(event) => onSearch(event.target.value)}
            placeholder="Search client, address or order ID…" /></label>
        <label className="filter-label"><span className="sr-only">Filter by delivery status</span>
          <select value={filter} onChange={(event) => onFilter(event.target.value as StatusFilter)}>
            <option value="all">All statuses</option>
            {Object.entries(statusLabels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {loading ? <p className="load-state" role="status">Loading delivery orders…</p>
        : unavailable ? <p className="load-state">Orders are unavailable. Refresh records to try again.</p>
        : visible.length === 0 ? <EmptyState title={hasFilters ? "No matching orders" : "No orders yet"}>
          {hasFilters ? "Try a different search or choose another status on this page."
            : canWrite ? "Create an order to start your dispatch queue." : "Orders will appear after a dispatcher or admin creates them."}
        </EmptyState> : (
        <div className="order-table" role="table" aria-label="Delivery orders">
          <div className="order-row order-labels" role="row">
            <div role="columnheader">Delivery</div><div role="columnheader">Status</div><div role="columnheader">Load</div>
            <div role="columnheader">Driver</div><div role="columnheader">Dispatch action</div>
          </div>
          {visible.map((order) => {
            const driver = drivers.find((item) => item.id === order.driver);
            const assignable = order.status === "queued" || order.status === "assigned";
            const action = order.status === "assigned" ? "in_transit" : order.status === "in_transit" ? "delivered" : null;
            return (
              <div className="order-row" role="row" key={order.id}>
                <div className="order-name" role="cell">
                  <div className="order-symbol"><Package size={20} aria-hidden /></div>
                  <div><button type="button" className="order-title-button" aria-haspopup="dialog"
                    aria-label={`View order details for ${order.client}, ${order.id.slice(0,8).toUpperCase()}`}
                    onClick={(event) => onInspect(order,event.currentTarget)}>{order.client}<ChevronRight size={16} aria-hidden /></button>
                    <span className="address"><MapPin size={13} aria-hidden />{order.address}</span>
                    <span className="order-meta">#{order.id.slice(0, 8).toUpperCase()} · Revision {order.version}</span></div>
                </div>
                <div role="cell"><span className={`status-pill ${order.status}`}><i aria-hidden />{statusLabels[order.status]}</span></div>
                <div className="order-load" role="cell"><strong>{order.volume.toLocaleString()}</strong> units</div>
                <div className="order-driver" role="cell">{driver ? <><span aria-hidden>{driver.name.slice(0, 1).toUpperCase()}</span>{driver.name}</> : "Unassigned"}</div>
                <div className="row-actions" role="cell">
                  {!canWrite || (!assignable && !action) ? <span className="muted">—</span> : <>
                    {action && <button className="button button-small" type="button" disabled={busy} onClick={() => onTransition(order, action)}>
                      {action === "in_transit" ? "Start delivery" : "Mark delivered"}
                    </button>}
                    {assignable && <select className="select-small" disabled={busy || drivers.length === 0} value="" aria-label={`Assign driver for ${order.client}`}
                      onChange={(event) => { if (event.target.value) onAssign(order, event.target.value); }}>
                      <option value="">{drivers.length === 0 ? "No drivers registered" : driver ? "Reassign driver" : "Assign a driver"}</option>
                      {drivers.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.capacity} units</option>)}
                    </select>}
                    {assignable && <button className="text-button danger" type="button" disabled={busy} onClick={() => onTransition(order, "cancelled")}>Cancel order</button>}
                  </>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {!loading && !unavailable && (orders.length > 0 || offset > 0) && (
        <div className="pagination">
          <span>Page {offset / orderPageSize + 1}</span>
          <div className="access-actions">
            <button type="button" className="secondary" disabled={busy || offset === 0} onClick={() => onPage(offset - orderPageSize)}><ChevronLeft size={17} aria-hidden /> Previous</button>
            <button type="button" className="secondary" disabled={busy || !hasNext} onClick={() => onPage(offset + orderPageSize)}>Next <ChevronRight size={17} aria-hidden /></button>
          </div>
        </div>
      )}
    </section>
  );
}

export function DriverBoard({ drivers, draft, busy, admin, loading, unavailable, onChange, onSubmit }: {
  drivers: Driver[]; draft: DriverDraft; busy: boolean; admin: boolean; loading: boolean; unavailable: boolean;
  onChange: (draft: DriverDraft) => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return <>
    {admin && <section className="panel composer" aria-labelledby="register-driver-title">
      <div className="section-heading"><div><h2 id="register-driver-title">Register a driver</h2><p>Set the maximum load a driver can carry across active assignments.</p></div></div>
      <form className="form-row driver-form" onSubmit={onSubmit}>
        <label>Driver name<input required maxLength={100} value={draft.name} disabled={busy} placeholder="Full name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })} /></label>
        <label>Capacity units<input required type="number" min="0.01" max="1000000" step="0.01" value={draft.capacity} disabled={busy}
          onChange={(event) => onChange({ ...draft, capacity: event.target.value ? event.target.valueAsNumber : "" })} /></label>
        <button className="button" type="submit" disabled={busy}><Plus size={17} aria-hidden /> Register driver</button>
      </form>
    </section>}
    <section className="panel driver-panel" aria-labelledby="driver-heading" aria-busy={loading}>
      <div className="section-heading"><div><h2 id="driver-heading">Driver roster</h2><p>Drivers registered to this workspace.</p></div><span className="neutral-chip">{drivers.length} registered</span></div>
      {loading ? <p className="load-state" role="status">Loading drivers…</p>
        : unavailable ? <p className="load-state">Drivers are unavailable. Refresh records to try again.</p>
          : drivers.length ? <ul className="driver-grid">
            {drivers.map((driver) => <li className="driver-card" key={driver.id}>
              <div className="driver-card-title"><span className="avatar">{driver.name.slice(0, 1).toUpperCase()}</span><div><h3>{driver.name}</h3><span className="order-meta">ID {driver.id.slice(0, 8).toUpperCase()}</span></div></div>
              <div className="capacity"><Truck size={17} aria-hidden /><span>Maximum load</span><strong>{driver.capacity.toLocaleString()} units</strong></div>
            </li>)}
          </ul> : <EmptyState title="No drivers registered" kind="drivers">{admin ? "Register a driver to start assigning deliveries." : "A workspace admin can register drivers here."}</EmptyState>}
    </section>
  </>;
}

export function AuditBoard({ events, busy, hasMore, onNext }: { events: AuditEvent[]; busy: boolean; hasMore: boolean; onNext: () => void }) {
  return <section className="panel audit-panel" aria-busy={busy} aria-labelledby="audit-heading">
    <div className="section-heading"><div><h2 id="audit-heading">Activity log</h2><p>A record of delivery, workspace and team access changes.</p></div>{events.length > 0 && <span className="neutral-chip"><ArrowUp size={14} aria-hidden /> Oldest first</span>}</div>
    {busy && events.length === 0 ? <p role="status" className="load-state">Loading activity…</p> : !events.length
      ? <EmptyState title="No activity to show" kind="audit">Changes will appear here after someone updates the workspace.</EmptyState>
      : <ol className="timeline">
        {events.map((event) => <li key={event.id}>
          <span className="time-symbol"><ClipboardList size={17} aria-hidden /></span>
          <div><h3>{eventLabels[event.action] || event.action}</h3>
            <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
            <details><summary>Event details</summary><dl><dt>Actor</dt><dd>{event.actor}</dd><dt>Record ID</dt><dd>{event.entity}</dd><dt>Change</dt><dd>{event.detail}</dd></dl></details>
          </div>
        </li>)}
      </ol>}
    {hasMore && <button type="button" className="secondary" disabled={busy} onClick={onNext}><ArrowDown size={16} aria-hidden /> Load more activity</button>}
  </section>;
}
