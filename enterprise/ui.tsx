import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { User } from "firebase/auth";
import { Building2, ClipboardList, History, LogOut, Plus, RefreshCw, Route, ShieldCheck, Truck, Users } from "lucide-react";
import "./ui.css";
import { CreateWorkspace, JoinWorkspace, SignInPanel, TeamAccess, type Workspace } from "./workspaces";
import { AuditBoard, DispatchSummary, DriverBoard, OrderBoard, OrderComposer, statusLabels, type AuditEvent, type Draft, type Driver, type DriverDraft, type Order, type OrderStatus, type StatusFilter } from "./dispatch";
import { fetchOrdersPage } from "./orders-page.mjs";
import { OrderDetailSheet } from "./order-detail";

const sections = {
  Orders: { title:"Orders", short:"Orders", description:"Manage assignments and track deliveries from intake to handoff.", icon:ClipboardList },
  Drivers: { title:"Drivers", short:"Drivers", description:"Manage the drivers and load capacities available to dispatch.", icon:Truck },
  "Audit history": { title:"Audit history", short:"Audit", description:"Review what changed, when it happened and who made the change.", icon:History },
  "Team access": { title:"Team access", short:"Team", description:"Invite teammates and manage permissions for this workspace.", icon:Users },
} as const;
type Section = keyof typeof sections;

function Operations() {
  const [mode, setMode] = useState("loading"),
    [user, setUser] = useState<User | null>(null),
    [selfServe, setSelfServe] = useState(false),
    [showCreate, setShowCreate] = useState(false),
    [loadingTenants, setLoadingTenants] = useState(false),
    [invitation, setInvitation] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("invite")),
    [readyForSignIn, setReadyForSignIn] = useState(false);
  const [tenants, setTenants] = useState<Workspace[]>([]),
    [tenant, setTenant] = useState(""),
    [orders, setOrders] = useState<Order[]>([]),
    [drivers, setDrivers] = useState<Driver[]>([]),
    [audit, setAudit] = useState<AuditEvent[]>([]);
  const [tab, setTab] = useState<Section>("Orders"),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [filter, setFilter] = useState<StatusFilter>("all"),
    [search, setSearch] = useState("");
  const [showOrderForm, setShowOrderForm] = useState(false);
  const [inspectedOrder, setInspectedOrder] = useState<Order | null>(null);
  const [teamRefresh, setTeamRefresh] = useState(0);
  const [recordsState, setRecordsState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [offset, setOffset] = useState(0),
    [hasNext, setHasNext] = useState(false),
    [auditCursor, setAuditCursor] = useState(0),
    [hasMoreAudit, setHasMoreAudit] = useState(false);
  const [orderForm, setOrderForm] = useState<Draft>({
      client: "",
      address: "",
      volume: 1,
    }),
    [driverForm, setDriverForm] = useState<DriverDraft>({ name: "", capacity: 100 });
  const [pendingKey, setPendingKey] = useState(() => crypto.randomUUID());
  const actionInProgress = useRef(false);
  const currentActor = useRef("");
  const ordersHeading = useRef<HTMLHeadingElement>(null);
  const inspectionTrigger = useRef<HTMLButtonElement>(null);
  const signedIn = mode === "local-demo" || Boolean(user);
  const selected = tenants.find((t) => t.id === tenant),
    canWrite = Boolean(selected && selected.role !== "viewer"),
    isAdmin = selected?.role === "admin";
  const api = useCallback(async (
    path: string,
    method = "GET",
    body?: unknown,
    key?: string,
  ) => {
    const liveToken = user ? await user.getIdToken() : "";
    const response = await fetch("/api" + path, {
      method,
      headers: {
        ...(liveToken ? { Authorization: "Bearer " + liveToken } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(
        (result.error || "Request failed") +
          " · Reference " +
          (response.headers.get("X-Request-ID") || "unavailable"),
      );
    return result;
  }, [user]);
  useEffect(() => {
    let unsubscribe: (() => void) | undefined,
      active = true;
    fetch("/api/config")
      .then((r) => {
        if (!r.ok) throw Error("Service unavailable");
        return r.json();
      })
      .then(async (c) => {
        if (!active) return;
        setMode(c.mode);
        setSelfServe(c.selfServe === true);
        if (c.mode === "firebase") {
          const { auth } = await import("./auth");
          const { onAuthStateChanged } = await import("firebase/auth");
          if (active)
            unsubscribe = onAuthStateChanged(auth, (u) => {
              const nextActor = u?.uid || "";
              if (currentActor.current !== nextActor) {
                currentActor.current = nextActor;
                switchWorkspace("");
                setTenants([]);
                setShowCreate(false);
              }
              setUser(u);
              setReadyForSignIn(true);
            });
        }
      })
      .catch((e) => {
        if (active) {
          setMode("error");
          setError(e.message);
        }
      });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);
  useEffect(() => {
    let active = true;
    if (signedIn) {
      setLoadingTenants(true);
      api("/tenants")
        .then((list) => {
          if (active) {
            setTenants(list);
            setTenant((current) => list.some((item: Workspace) => item.id === current) ? current : list[0]?.id || "");
          }
        })
        .catch((e) => { if (active) setError(e.message); })
        .finally(() => { if (active) setLoadingTenants(false); });
    } else {
      setTenants([]);
      setTenant("");
      setLoadingTenants(false);
    }
    return () => { active = false; };
  }, [signedIn, api]);
  useEffect(() => {
    function readInvitation() {
      setInvitation(new URLSearchParams(window.location.hash.slice(1)).get("invite"));
    }
    window.addEventListener("hashchange", readInvitation);
    return () => window.removeEventListener("hashchange", readInvitation);
  }, []);
  async function load(company = tenant, page = offset) {
    if (!company) return;
    const root = "/tenants/" + encodeURIComponent(company);
    const [pageData, people] = await Promise.all([
      fetchOrdersPage(api, root, page),
      api(root + "/drivers"),
    ]);
    setOrders(pageData.orders);
    setDrivers(people);
    setHasNext(pageData.hasNext);
    setRecordsState("ready");
  }
  useEffect(() => {
    let active = true;
    setOrders([]);
    setDrivers([]);
    setHasNext(false);
    if (tenant) {
      setRecordsState("loading");
      setError("");
      setAudit([]);
      setAuditCursor(0);
      setHasMoreAudit(false);
      setOffset(0);
      const root = "/tenants/" + encodeURIComponent(tenant);
      Promise.all([
        fetchOrdersPage(api, root, 0),
        api(root + "/drivers"),
      ])
        .then(([pageData, people]) => {
          if (active) {
            setOrders(pageData.orders);
            setDrivers(people);
            setHasNext(pageData.hasNext);
            setRecordsState("ready");
          }
        })
        .catch((e) => {
          if (active) {
            setRecordsState("unavailable");
            setError(e.message);
          }
        });
    }
    return () => {
      active = false;
    };
  }, [tenant, api]);
  async function action(work: () => Promise<void>) {
    if (actionInProgress.current) return;
    actionInProgress.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (e: any) {
      setError(e.message);
    } finally {
      actionInProgress.current = false;
      setBusy(false);
    }
  }
  function switchWorkspace(workspaceId: string) {
    setOrders([]);
    setDrivers([]);
    setHasNext(false);
    setRecordsState("loading");
    setAudit([]);
    setAuditCursor(0);
    setHasMoreAudit(false);
    setOffset(0);
    setTenant(workspaceId);
    setTab("Orders");
    setFilter("all");
    setSearch("");
    setShowOrderForm(false);
    setInspectedOrder(null);
    setOrderForm({ client:"", address:"", volume:1 });
    setDriverForm({ name:"", capacity:100 });
    setPendingKey(crypto.randomUUID());
  }
  function openWorkspace(workspace: Workspace) {
    setShowCreate(false);
    setTenants((list) => [...list.filter((item) => item.id !== workspace.id), workspace]);
    if (workspace.id !== tenant) switchWorkspace(workspace.id);
  }
  function dismissInvitation() {
    setInvitation(null);
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  async function refreshMembership() {
    const list: Workspace[] = await api("/tenants");
    setTenants(list);
    const updated = list.find((item) => item.id === tenant);
    if (!updated) switchWorkspace(list[0]?.id || "");
    else if (updated.role !== "admin") setTab("Orders");
    return updated?.role === "admin";
  }
  async function history(more = false) {
    const rows = await api(
      "/tenants/" +
        encodeURIComponent(tenant) +
        "/audit?after=" +
        (more ? auditCursor : 0),
    );
    setAudit((p) => (more ? [...p, ...rows] : rows));
    if (!more || rows.length) setAuditCursor(rows.at(-1)?.id || 0);
    setHasMoreAudit(rows.length === 100);
  }
  async function refreshSection() {
    if (tab === "Audit history") return history();
    if (tab === "Team access") {
      if (await refreshMembership()) setTeamRefresh((value) => value + 1);
      return;
    }
    await load();
  }
  const root = "/tenants/" + encodeURIComponent(tenant);
  const visible = orders.filter(
    (o) =>
      (filter === "all" || o.status === filter) &&
      (o.client + " " + o.address + " " + o.id)
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  function chooseSection(next: Section) {
    setTab(next);
    if (next === "Audit history") action(() => history());
  }

  function changeOrder(order: Order, status: OrderStatus) {
    if (status === "cancelled" && !window.confirm("Cancel this order? It will remain in the activity log.")) return;
    action(async () => {
      await api(root + "/orders/" + order.id + "/status", "POST", { status, version: order.version });
      await load();
      setNotice(`Order updated to ${statusLabels[status].toLowerCase()}.`);
    });
  }

  function closeComposer() {
    setShowOrderForm(false);
    ordersHeading.current?.focus();
  }
  function closeOrderDetails() {
    setInspectedOrder(null);
    if (inspectionTrigger.current?.isConnected) inspectionTrigger.current.focus({ preventScroll:true });
    else ordersHeading.current?.focus({ preventScroll:true });
    inspectionTrigger.current = null;
  }

  async function signOutAccount() {
    const { auth } = await import("./auth");
    const { signOut } = await import("firebase/auth");
    await signOut(auth);
    switchWorkspace("");
    setTenants([]);
    setShowCreate(false);
  }
  async function signInWithGoogle() {
    const { auth } = await import("./auth");
    const { signInWithPopup, GoogleAuthProvider } = await import("firebase/auth");
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
      await signInWithPopup(auth, provider);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : "";
      if (code === "auth/popup-closed-by-user") throw new Error("Google sign-in was closed. Choose Continue with Google to try again.");
      if (code === "auth/popup-blocked") throw new Error("Allow pop-ups for this site and choose Continue with Google again.");
      if (code === "auth/network-request-failed") throw new Error("Google sign-in could not connect. Check your connection and try again.");
      throw new Error("Google sign-in is unavailable. Contact the workspace administrator if the problem continues.");
    }
  }

  const assetBrand = <a className="brand" href="/" aria-label="OptiRoute home"><span className="brand-symbol"><Route size={22} aria-hidden /></span>
    <span>OptiRoute<small>Operations</small></span></a>;
  const alerts = <>{error && <p role="alert" className="error">{error}</p>}{notice && <p role="status" className="success">{notice}</p>}</>;
  const signInPending = mode === "loading" || (mode === "firebase" && !readyForSignIn);
  const invitationPanel = invitation && <JoinWorkspace key={invitation} token={invitation} primaryHeading={!tenant} busy={busy || loadingTenants} action={action}
    api={api} onDismiss={dismissInvitation} onJoined={(workspace) => {
      dismissInvitation();
      openWorkspace(workspace);
      setNotice("Workspace joined.");
    }} />;
  const workspaceSetup = <CreateWorkspace primaryHeading={!tenant} busy={busy} api={api} action={action}
    onCancel={tenant ? () => setShowCreate(false) : undefined}
    onCreated={(workspace) => {
      openWorkspace(workspace);
      setNotice("Workspace created. Add a driver or invite your team when you’re ready.");
    }} />;

  if (!signedIn || !tenant) {
    return <div className="auth-layout">
      <div className="auth-content">
        {assetBrand}
        <main id="main-content" className="auth-main">
          {alerts}
          {signInPending || loadingTenants ? <p className="load-state" role="status">{signedIn ? "Loading workspaces…" : "Loading sign-in…"}</p>
            : !signedIn && mode === "firebase" ? <SignInPanel hasInvitation={Boolean(invitation)} busy={busy} onSignIn={() => action(signInWithGoogle)} />
            : signedIn ? invitationPanel || (selfServe ? workspaceSetup : <section className="access-panel panel">
              <h1>No workspace access yet</h1><p>Ask a company admin to send you an invitation link.</p>
            </section>) : null}
          {user && <button type="button" className="secondary auth-signout" disabled={busy} onClick={() => action(signOutAccount)}><LogOut size={16} aria-hidden /> Sign out</button>}
        </main>
      </div>
      <div className="auth-visual">
        <div className="auth-pattern" aria-hidden />
        <div className="auth-visual-content">
          <div className="auth-mark"><Route size={50} strokeWidth={1.4} aria-hidden /></div>
          <h2>Dispatch from intake to handoff.</h2>
          <p>Workspace members can assign drivers, update deliveries, and review changes.</p>
          <div className="auth-workflow" aria-hidden><span><ClipboardList size={17} /> Order</span><span><Truck size={17} /> Dispatch</span><span><ShieldCheck size={17} /> Handoff</span></div>
        </div>
      </div>
    </div>;
  }

  const screen = sections[tab];
  return (
    <div className="workspace">
      <a className="skip-link" href="#main-content">Skip to workspace content</a>
      <aside className="sidebar">
        {assetBrand}
        <div className="side-workspace">
          <Building2 size={18} aria-hidden />
          <div><small>Workspace</small><strong>{selected?.name}</strong></div>
        </div>
        <nav aria-label="Operations sections">
          {(Object.keys(sections) as Section[]).filter((item) => isAdmin || !["Audit history","Team access"].includes(item)).map((item) => {
            const Icon = sections[item].icon;
            return <button key={item} type="button" disabled={busy} aria-current={tab === item ? "page" : undefined}
              aria-label={sections[item].title} onClick={() => chooseSection(item)}>
              <Icon size={18} aria-hidden /><span className="nav-wide">{sections[item].title}</span><span className="nav-short">{sections[item].short}</span>
            </button>;
          })}
        </nav>
        <div className="sidebar-account">
          <span className="account-avatar" aria-hidden>{(user?.email || selected?.name || "O").slice(0,1).toUpperCase()}</span>
          <div><strong>{user?.email || "Sample operator"}</strong><small>{selected?.role}</small></div>
        </div>
      </aside>
      <main id="main-content" tabIndex={-1}>
        <header className="topbar">
          <div className="topbar-identity"><Building2 size={17} aria-hidden /><span>{selected?.name}</span><span className="topbar-slash" aria-hidden>/</span><strong>{screen.title}</strong></div>
          <div className="topbar-actions">
            {mode === "local-demo" && <span className="demo-chip" title="Simulated records stored on this device">Local demo</span>}
            {user && <button className="secondary sign-out" type="button" disabled={busy} onClick={() => action(signOutAccount)}>
              <LogOut size={16} aria-hidden /> Sign out
            </button>}
          </div>
        </header>
        <div className="main-content">
          <div className="page-header">
            <div><h1 ref={ordersHeading} tabIndex={-1}>{screen.title}</h1><p>{screen.description}</p></div>
            <div className="workspace-actions">
              <label className="workspace-select"><span className="sr-only">Switch workspace</span>
                <select value={tenant} disabled={busy} onChange={(event) => switchWorkspace(event.target.value)}>
                  {tenants.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              {selfServe && !showCreate && <button type="button" className="secondary" disabled={busy} onClick={() => setShowCreate(true)}>
                <Plus size={16} aria-hidden /> New workspace
              </button>}
              <button type="button" className="secondary icon-button" disabled={busy} aria-label="Refresh records" title="Refresh records" onClick={() => action(refreshSection)}>
                <RefreshCw size={17} aria-hidden />
              </button>
            </div>
          </div>
          {alerts}
          {invitationPanel}
          {showCreate && workspaceSetup}
          {tab === "Orders" && <>
            <DispatchSummary orders={orders} loading={recordsState !== "ready"} status={filter} onFilter={setFilter}
              onOpen={canWrite && !showOrderForm && !busy ? () => setShowOrderForm(true) : undefined} />
            {canWrite && showOrderForm && <OrderComposer draft={orderForm} busy={busy} onCancel={closeComposer} onChange={(next) => {
              setPendingKey(crypto.randomUUID());
              setOrderForm(next);
            }} onSubmit={(event) => {
              event.preventDefault();
              action(async () => {
                await api(root + "/orders", "POST", orderForm, pendingKey);
                setPendingKey(crypto.randomUUID());
                setOrderForm({ client:"", address:"", volume:1 });
                setOffset(0);
                setFilter("all");
                setSearch("");
                await load(tenant,0);
                closeComposer();
                setNotice("Order added to the dispatch queue.");
              });
            }} />}
            <OrderBoard orders={orders} visible={visible} drivers={drivers} loading={recordsState === "loading"} unavailable={recordsState === "unavailable"}
              busy={busy} canWrite={canWrite} search={search} filter={filter} offset={offset} hasNext={hasNext} onSearch={setSearch} onFilter={setFilter}
              onPage={(page) => action(async () => { await load(tenant,page); setOffset(page); })}
              onAssign={(order, driverId) => action(async () => {
                await api(root + "/orders/" + order.id + "/assign", "POST", { driverId,version:order.version });
                await load();
                setNotice("Driver assignment saved.");
              })}
              onTransition={changeOrder} onInspect={(order,trigger) => {
                inspectionTrigger.current = trigger;
                setInspectedOrder(order);
              }} />
            {inspectedOrder && <OrderDetailSheet key={inspectedOrder.id} initialOrder={inspectedOrder}
              path={root + "/orders/" + encodeURIComponent(inspectedOrder.id)} api={api} busy={busy} canWrite={canWrite}
              action={action} onClose={closeOrderDetails} onChanged={() => load()} />}
          </>}
          {tab === "Drivers" && <DriverBoard drivers={drivers} draft={driverForm} busy={busy} admin={isAdmin} loading={recordsState === "loading"}
            unavailable={recordsState === "unavailable"} onChange={setDriverForm} onSubmit={(event) => {
              event.preventDefault();
              action(async () => {
                await api(root + "/drivers", "POST", driverForm);
                setDriverForm({ name:"", capacity:100 });
                await load();
                setNotice("Driver registered.");
              });
            }} />}
          {tab === "Audit history" && isAdmin && <AuditBoard events={audit} hasMore={hasMoreAudit} busy={busy} onNext={() => action(() => history(true))} />}
          {tab === "Team access" && isAdmin && <TeamAccess key={tenant} root={root} actor={mode === "local-demo" ? "local-owner" : user?.uid}
            api={api} busy={busy} refreshVersion={teamRefresh} action={action} onAccessChanged={refreshMembership} onNotice={setNotice} />}
        </div>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Operations />);
