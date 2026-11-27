import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ClipboardList, Clock3, MapPin, Package, RefreshCw, Truck, UserRound, X } from "lucide-react";
import { statusLabels, type Order, type OrderStatus } from "./dispatch";
import type { Api } from "./workspaces";

type DriverSnapshot = { id: string; name: string; capacity: number; activeLoad: number };
type DriverOption = { id: string; name: string; availableLoad: number; canFit: boolean };
type OrderEvent = {
  id: number; action: string; at: string; fromStatus: OrderStatus | null; toStatus: OrderStatus | null; driverName: string | null;
};
type Details = {
  order: Order & { created: string; updated: string };
  assignedDriver: DriverSnapshot | null;
  driverOptions: DriverOption[];
  events: OrderEvent[];
};
const phases = [
  { value:"queued", title:"Intake", icon:ClipboardList },
  { value:"assigned", title:"Assigned", icon:UserRound },
  { value:"in_transit", title:"In transit", icon:Truck },
  { value:"delivered", title:"Delivered", icon:Check },
] as const;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle:"medium", timeStyle:"short" });
const units = (load: number) => load.toLocaleString(undefined, { maximumFractionDigits:2 });

function eventCopy(event: OrderEvent) {
  if (event.action === "order.created") return { title:"Order created", description:"Added to the dispatch queue.", icon:ClipboardList };
  if (event.action === "order.assigned") return {
    title:"Driver assigned", description:event.driverName || "Driver assignment recorded.", icon:UserRound,
  };
  if (event.toStatus === "in_transit") return { title:"Delivery started", description:"Status changed to in transit.", icon:Truck };
  if (event.toStatus === "delivered") return { title:"Marked delivered", description:"The delivery was closed in OptiRoute.", icon:Check };
  if (event.toStatus === "cancelled") return { title:"Order cancelled", description:"Dispatch stopped for this order.", icon:X };
  return { title:"Status updated", description:event.toStatus ? statusLabels[event.toStatus] : "", icon:Clock3 };
}

function OrderProgress({ status }: { status: OrderStatus }) {
  if (status === "cancelled") return <p className="inspector-cancelled"><X size={17} aria-hidden /> This delivery was cancelled.</p>;
  const current = phases.findIndex((phase) => phase.value === status);
  return (
    <ol className="inspector-progress" aria-label="Delivery progress">
      {phases.map(({ value, title, icon:Icon }, index) => (
        <li key={value} className={index === current ? "current" : index < current ? "complete" : ""} aria-current={index === current ? "step" : undefined}>
          <span className="inspector-step-icon">{index < current ? <Check size={17} aria-hidden /> : <Icon size={17} aria-hidden />}</span>
          <span>{title}</span>
        </li>
      ))}
    </ol>
  );
}

export function OrderDetailSheet({ initialOrder, path, api, busy, canWrite, action, onClose, onChanged }: {
  initialOrder: Order; path: string; api: Api; busy: boolean; canWrite: boolean;
  action: (work: () => Promise<void>) => Promise<void>; onClose: () => void; onChanged: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [details, setDetails] = useState<Details | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [mutationError, setMutationError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [candidate, setCandidate] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const refresh = useCallback(async () => {
    setLoadError("");
    setLoading(true);
    try {
      setDetails(await api(path));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Unable to load this order.");
    } finally {
      setLoading(false);
    }
  }, [api,path]);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    title.current?.focus({ preventScroll:true });
    return () => { if (element?.open) element.close(); };
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const order = details?.order ?? initialOrder;
  const driver = details?.assignedDriver;
  const blocked = busy || loading || Boolean(loadError);
  const mutable = canWrite && (order.status === "queued" || order.status === "assigned" || order.status === "in_transit");
  const canAssign = canWrite && (order.status === "queued" || order.status === "assigned");
  const canCancel = canAssign;
  const canAdvance = canWrite && (order.status === "assigned" || order.status === "in_transit");
  const selected = details?.driverOptions.find((item) => item.id === candidate && item.id !== order.driver && item.canFit);

  function save(endpoint: string, values: { status: OrderStatus } | { driverId: string }, announcement: string) {
    void action(async () => {
      setMutationError("");
      setFeedback("");
      try {
        await api(path + endpoint, "POST", { ...values, version:order.version });
      } catch (error) {
        setMutationError(error instanceof Error ? error.message : "The update could not be saved.");
        await refresh();
        return;
      }
      setCandidate("");
      setConfirmCancel(false);
      setFeedback(announcement);
      await Promise.allSettled([refresh(),onChanged()]);
    });
  }

  return (
    <dialog ref={dialog} className="order-sheet" aria-labelledby="order-sheet-title"
      onClose={onClose} onCancel={(event) => { event.preventDefault(); dialog.current?.close(); }}>
      <div className="inspector">
        <header className="inspector-header">
          <div>
            <p className="inspector-reference"><Package size={17} aria-hidden /> Order {order.id.slice(0,8).toUpperCase()}</p>
            <h2 id="order-sheet-title" ref={title} tabIndex={-1}>{order.client}</h2>
            <p className="inspector-location"><MapPin size={17} aria-hidden />{order.address}</p>
          </div>
          <button type="button" className="inspector-close" aria-label="Close order details" onClick={() => dialog.current?.close()}><X size={20} aria-hidden /></button>
        </header>
        <div className="inspector-body" aria-busy={loading || busy}>
          <section className="inspector-card" aria-labelledby="order-progress-title">
            <div className="inspector-card-heading"><h3 id="order-progress-title">Delivery progress</h3>
              <span className={`status-pill ${order.status}`}><i aria-hidden />{statusLabels[order.status]}</span></div>
            <OrderProgress status={order.status} />
            <dl className="inspector-traits">
              <div><dt>Load</dt><dd>{units(order.volume)} units</dd></div>
              <div><dt>Revision</dt><dd>{order.version}</dd></div>
              {details && <div><dt>Last updated</dt><dd><time dateTime={details.order.updated}>{dateFormat.format(new Date(details.order.updated))}</time></dd></div>}
            </dl>
          </section>
          {loading && !details && <p className="load-state" role="status">Loading assignment and activity…</p>}
          {loadError && <div className="error inspector-feedback" role="alert"><span>{loadError}</span>
            <button type="button" className="secondary" disabled={loading || busy} onClick={() => void refresh()}><RefreshCw size={15} aria-hidden /> Retry</button></div>}
          {mutationError && <p className="error" role="alert">{mutationError}</p>}
          {feedback && <p className="success" role="status">{feedback}</p>}

          {details && <section className="inspector-card" aria-labelledby="order-driver-title">
            <div className="inspector-card-heading"><h3 id="order-driver-title">Driver assignment</h3><Truck size={18} aria-hidden /></div>
            {driver ? (
              <div className="inspector-driver">
                <div className="inspector-driver-row"><span className="avatar" aria-hidden>{driver.name.slice(0,1).toUpperCase()}</span>
                  <div><strong>{driver.name}</strong><p>{units(driver.activeLoad)} of {units(driver.capacity)} units committed</p></div></div>
                <meter aria-label="Driver capacity committed" min={0} max={driver.capacity} value={driver.activeLoad} />
              </div>
            ) : <p className="inspector-muted">No driver assigned.</p>}
            {canAssign && (details.driverOptions.length ? <form className="inspector-assign" onSubmit={(event) => {
              event.preventDefault();
              if (selected) save("/assign",{driverId:selected.id},"Driver assignment saved.");
            }}>
              <label>{driver ? "Choose a different driver" : "Choose a driver"}
                <select disabled={blocked} value={candidate} onChange={(event) => setCandidate(event.target.value)}>
                  <option value="">Select a driver</option>
                  {details.driverOptions.map((item) => (
                    <option key={item.id} value={item.id} disabled={!item.canFit || item.id === order.driver}>
                      {item.name} · {item.id === order.driver ? "current driver" : item.canFit ? units(item.availableLoad) + " units available" : "insufficient capacity"}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className="button" disabled={blocked || !selected}>{driver ? "Reassign" : "Assign driver"}</button>
            </form> : <p className="inspector-muted">Register a driver in Drivers before assigning this order.</p>)}
            {mutable && (canAdvance || canCancel) && <div className="inspector-actions">
              {canAdvance && <button type="button" className="button" disabled={blocked} onClick={() => {
                const inTransit = order.status === "in_transit";
                save("/status",{status:inTransit ? "delivered" : "in_transit"},inTransit ? "Delivery marked as delivered." : "Delivery started.");
              }}><ArrowRight size={17} aria-hidden />{order.status === "in_transit" ? "Mark delivered" : "Start delivery"}</button>}
              {canCancel && (confirmCancel ? <>
                <button type="button" className="text-button danger" disabled={blocked}
                  onClick={() => save("/status",{status:"cancelled"},"Order cancelled.")}>Confirm cancellation</button>
                <button type="button" className="secondary" disabled={blocked} onClick={() => setConfirmCancel(false)}>Keep order</button>
              </> : <button type="button" className="text-button danger" disabled={blocked} onClick={() => setConfirmCancel(true)}>Cancel order</button>)}
            </div>}
          </section>}

          {details && <section className="inspector-card" aria-labelledby="order-activity-title">
            <div className="inspector-card-heading"><h3 id="order-activity-title">Order activity</h3><Clock3 size={18} aria-hidden /></div>
            {details.events.length ? <ol className="inspector-timeline">
              {details.events.map((event) => {
                const { title, description, icon:Icon } = eventCopy(event);
                return <li key={event.id}><span className="inspector-event-icon"><Icon size={15} aria-hidden /></span>
                  <div><strong>{title}</strong>{description && <p>{description}</p>}</div>
                  <time dateTime={event.at}>{dateFormat.format(new Date(event.at))}</time></li>;
              })}
            </ol> : <p className="inspector-muted">No activity has been recorded for this order.</p>}
            {details.events.length === 30 && <p className="inspector-muted">Showing the latest 30 recorded events.</p>}
          </section>}
        </div>
      </div>
    </dialog>
  );
}
