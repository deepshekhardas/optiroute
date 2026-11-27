import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { User } from "firebase/auth";
import "./ui.css";
import { CreateWorkspace, JoinWorkspace, SignInPanel, TeamAccess, type Workspace } from "./workspaces";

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
    [orders, setOrders] = useState<any[]>([]),
    [drivers, setDrivers] = useState<any[]>([]),
    [audit, setAudit] = useState<any[]>([]);
  const [tab, setTab] = useState("Orders"),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [filter, setFilter] = useState("all"),
    [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0),
    [hasNext, setHasNext] = useState(false),
    [auditCursor, setAuditCursor] = useState(0);
  const [orderForm, setOrderForm] = useState({
      client: "",
      address: "",
      volume: 1,
    }),
    [driverForm, setDriverForm] = useState({ name: "", capacity: 100 });
  const [pendingKey, setPendingKey] = useState(() => crypto.randomUUID());
  const actionInProgress = useRef(false);
  const currentActor = useRef("");
  const signedIn = mode === "local-demo" || Boolean(user);
  const selected = tenants.find((t) => t.id === tenant),
    canWrite = selected && selected.role !== "viewer",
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
    const [rows, people] = await Promise.all([
      api(root + "/orders?limit=50&offset=" + page),
      api(root + "/drivers"),
    ]);
    setOrders(rows);
    setDrivers(people);
    setHasNext(rows.length === 50);
  }
  useEffect(() => {
    let active = true;
    setOrders([]);
    setDrivers([]);
    setHasNext(false);
    if (tenant) {
      setError("");
      setAudit([]);
      setAuditCursor(0);
      setOffset(0);
      const root = "/tenants/" + encodeURIComponent(tenant);
      Promise.all([
        api(root + "/orders?limit=50&offset=0"),
        api(root + "/drivers"),
      ])
        .then(([rows, people]) => {
          if (active) {
            setOrders(rows);
            setDrivers(people);
            setHasNext(rows.length === 50);
          }
        })
        .catch((e) => {
          if (active) setError(e.message);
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
    setAudit([]);
    setAuditCursor(0);
    setOffset(0);
    setTenant(workspaceId);
    setTab("Orders");
    setFilter("all");
    setSearch("");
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
    setAuditCursor(rows.at(-1)?.id || 0);
  }
  const root = "/tenants/" + encodeURIComponent(tenant);
  const visible = orders.filter(
    (o) =>
      (filter === "all" || o.status === filter) &&
      (o.client + " " + o.address + " " + o.id)
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  return (
    <div className="workspace">
      <aside>
        <a className="brand" href="/">
          ◎ OptiRoute <small>OPERATIONS</small>
        </a>
        {tenant && <><p className="aside-label">WORKSPACE</p>
        <nav aria-label="Operations sections">
          {[
            "Orders",
            "Drivers",
            ...(isAdmin ? ["Audit history", "Team access"] : []),
          ].map((item) => (
            <button
              key={item}
              disabled={busy}
              aria-current={tab === item ? "page" : undefined}
              onClick={() => {
                setTab(item);
                if (item === "Audit history") action(() => history());
              }}
            >
              {item}
              <span>↗</span>
            </button>
          ))}
        </nav>
        </>}
        <p className="aside-foot">
          Controlled workflows.
          <br />
          Clear accountability.
        </p>
      </aside>
      <main>
        <header>
          <div>
            <p className="eyebrow">OPERATIONS / {tab.toUpperCase()}</p>
            <h1>{tab === "Orders" ? "Every delivery. One workspace." : tab}</h1>
          </div>
          <div className="identity">
            {mode === "local-demo"
              ? "Local sample workspace"
              : user?.email || "Sign in required"}
            {selected && <span>{selected.role}</span>}
            {user && <button className="secondary sign-out" type="button" disabled={busy}
              onClick={() => action(async () => {
                const { auth } = await import("./auth");
                const { signOut } = await import("firebase/auth");
                await signOut(auth);
                switchWorkspace("");
                setTenants([]);
                setShowCreate(false);
              })}>Sign out</button>}
          </div>
        </header>
        {mode === "local-demo" && <p className="environment sample">
          Local demo · This workspace uses synthetic deliveries and keeps changes on this device.
        </p>}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="success">
            {notice}
          </p>
        )}
        {(mode === "loading" || (mode === "firebase" && !readyForSignIn)) &&
          <p role="status">Loading sign-in…</p>}
        {!signedIn && mode === "firebase" && readyForSignIn &&
          <SignInPanel hasInvitation={Boolean(invitation)} busy={busy} onSignIn={() => action(async () => {
            const { auth } = await import("./auth");
            const { signInWithPopup, GoogleAuthProvider } = await import("firebase/auth");
            const provider = new GoogleAuthProvider();
            provider.setCustomParameters({ prompt: "select_account" });
            await signInWithPopup(auth, provider);
          })} />}
        {signedIn && (
          <>
            {invitation && <JoinWorkspace key={invitation} token={invitation} busy={busy} action={action}
              api={api} onDismiss={dismissInvitation} onJoined={(workspace) => {
                dismissInvitation();
                openWorkspace(workspace);
                setNotice("Workspace joined.");
              }} />}
            {loadingTenants && !tenant && <p role="status">Loading workspaces…</p>}
            {selfServe && (showCreate || (!tenant && !invitation && !loadingTenants)) &&
              <CreateWorkspace busy={busy} api={api} action={action}
                onCancel={tenant ? () => setShowCreate(false) : undefined}
                onCreated={(workspace) => {
                  openWorkspace(workspace);
                  setNotice("Workspace created. Add a driver or invite your team when you’re ready.");
                }} />}
            {!tenant && !selfServe && !invitation && !loadingTenants && (
              <section className="access-panel panel">
                <h2>No workspace access yet</h2>
                <p>Ask a company admin to send you an invitation link.</p>
              </section>
            )}
            {tenant && <div className="workspace-bar">
              <label>
                Workspace
                <select
                  value={tenant}
                  disabled={busy}
                  onChange={(e) => switchWorkspace(e.target.value)}
                >
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {t.role}
                    </option>
                  ))}
                </select>
              </label>
              <div className="access-actions">
                {selfServe && !showCreate && <button type="button" className="secondary"
                  disabled={busy} onClick={() => setShowCreate(true)}>New workspace</button>}
                <button type="button" className="secondary" disabled={busy}
                  onClick={() => action(() => load())}>Refresh records</button>
              </div>
            </div>}
            {tenant && (
              <>
                <div className="stats">
                  <article>
                    <span>Orders on this page</span>
                    <strong>{orders.length}</strong>
                  </article>
                  <article>
                    <span>Awaiting assignment</span>
                    <strong>
                      {orders.filter((o) => o.status === "queued").length}
                    </strong>
                  </article>
                  <article>
                    <span>In transit</span>
                    <strong>
                      {orders.filter((o) => o.status === "in_transit").length}
                    </strong>
                  </article>
                  <article>
                    <span>Registered drivers</span>
                    <strong>{drivers.length}</strong>
                  </article>
                </div>
                {tab === "Orders" && (
                  <>
                    <div className="toolbar">
                      <label>
                        Search this page
                        <input
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                          placeholder="Client, address or order ID"
                        />
                      </label>
                      <label>
                        Status
                        <select
                          value={filter}
                          onChange={(e) => setFilter(e.target.value)}
                        >
                          {[
                            "all",
                            "queued",
                            "assigned",
                            "in_transit",
                            "delivered",
                            "cancelled",
                          ].map((s) => (
                            <option key={s}>{s}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {canWrite && (
                      <form
                        className="panel form-row"
                        onSubmit={(e) => {
                          e.preventDefault();
                          action(async () => {
                            await api(
                              root + "/orders",
                              "POST",
                              orderForm,
                              pendingKey,
                            );
                            setPendingKey(crypto.randomUUID());
                            setOrderForm({
                              client: "",
                              address: "",
                              volume: 1,
                            });
                            setOffset(0);
                            await load(tenant, 0);
                            setNotice("Order saved.");
                          });
                        }}
                      >
                        <label>
                          Client
                          <input
                            required
                            maxLength={100}
                            value={orderForm.client}
                            disabled={busy}
                            onChange={(e) => {
                              setPendingKey(crypto.randomUUID());
                              setOrderForm({
                                ...orderForm,
                                client: e.target.value,
                              });
                            }}
                          />
                        </label>
                        <label>
                          Delivery address
                          <input
                            required
                            maxLength={300}
                            value={orderForm.address}
                            disabled={busy}
                            onChange={(e) => {
                              setPendingKey(crypto.randomUUID());
                              setOrderForm({
                                ...orderForm,
                                address: e.target.value,
                              });
                            }}
                          />
                        </label>
                        <label>
                          Load units
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            max="1000000"
                            required
                            value={orderForm.volume}
                            disabled={busy}
                            onChange={(e) => {
                              setPendingKey(crypto.randomUUID());
                              setOrderForm({
                                ...orderForm,
                                volume: Number(e.target.value),
                              });
                            }}
                          />
                        </label>
                        <button disabled={busy}>Create order</button>
                      </form>
                    )}
                    <section className="panel table-scroll">
                      <table>
                        <caption>
                          Company orders · page {offset / 50 + 1} · quantities
                          use shared load units
                        </caption>
                        <thead>
                          <tr>
                            <th>Client / address</th>
                            <th>Status</th>
                            <th>Load</th>
                            <th>Driver</th>
                            <th>Version</th>
                            <th>Next action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visible.map((o) => (
                            <tr key={o.id}>
                              <td>
                                <strong>{o.client}</strong>
                                <small>{o.address}</small>
                                <small className="mono">
                                  {o.id.slice(0, 8)}
                                </small>
                              </td>
                              <td>
                                <span className={"status " + o.status}>
                                  {o.status.replace("_", " ")}
                                </span>
                              </td>
                              <td>{o.volume}</td>
                              <td>
                                {drivers.find((d) => d.id === o.driver)?.name ||
                                  "Unassigned"}
                              </td>
                              <td>v{o.version}</td>
                              <td>
                                {canWrite && (
                                  <div className="row-actions">
                                    {["queued", "assigned"].includes(
                                      o.status,
                                    ) && (
                                      <select
                                        aria-label={"Assign " + o.client}
                                        disabled={busy}
                                        value=""
                                        onChange={(e) => {
                                          const id = e.target.value;
                                          if (id)
                                            action(async () => {
                                              await api(
                                                root +
                                                  "/orders/" +
                                                  o.id +
                                                  "/assign",
                                                "POST",
                                                {
                                                  driverId: id,
                                                  version: o.version,
                                                },
                                              );
                                              await load();
                                              setNotice("Assignment saved.");
                                            });
                                        }}
                                      >
                                        <option value="">Assign driver…</option>
                                        {drivers.map((d) => (
                                          <option key={d.id} value={d.id}>
                                            {d.name} · {d.capacity} units
                                          </option>
                                        ))}
                                      </select>
                                    )}
                                    {["assigned", "in_transit"].includes(
                                      o.status,
                                    ) && (
                                      <button
                                        disabled={busy}
                                        onClick={() =>
                                          action(async () => {
                                            await api(
                                              root +
                                                "/orders/" +
                                                o.id +
                                                "/status",
                                              "POST",
                                              {
                                                status:
                                                  o.status === "assigned"
                                                    ? "in_transit"
                                                    : "delivered",
                                                version: o.version,
                                              },
                                            );
                                            await load();
                                          })
                                        }
                                      >
                                        {o.status === "assigned"
                                          ? "Start delivery"
                                          : "Mark delivered"}
                                      </button>
                                    )}
                                    {["queued", "assigned"].includes(
                                      o.status,
                                    ) && (
                                      <button
                                        className="secondary"
                                        disabled={busy}
                                        onClick={() =>
                                          action(async () => {
                                            if (
                                              !window.confirm(
                                                "Cancel this order? It will remain in audit history.",
                                              )
                                            )
                                              return;
                                            await api(
                                              root +
                                                "/orders/" +
                                                o.id +
                                                "/status",
                                              "POST",
                                              {
                                                status: "cancelled",
                                                version: o.version,
                                              },
                                            );
                                            await load();
                                          })
                                        }
                                      >
                                        Cancel
                                      </button>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {!visible.length && (
                        <p className="empty">
                          No matching orders on this page.
                        </p>
                      )}
                    </section>
                    <div className="pagination">
                      <button
                        disabled={busy || offset === 0}
                        className="secondary"
                        onClick={() =>
                          action(async () => {
                            await load(tenant, offset - 50);
                            setOffset(offset - 50);
                          })
                        }
                      >
                        Previous page
                      </button>
                      <button
                        disabled={busy || !hasNext}
                        className="secondary"
                        onClick={() =>
                          action(async () => {
                            await load(tenant, offset + 50);
                            setOffset(offset + 50);
                          })
                        }
                      >
                        Next page
                      </button>
                    </div>
                  </>
                )}
                {tab === "Drivers" && (
                  <>
                    {isAdmin && (
                      <form
                        className="panel form-row"
                        onSubmit={(e) => {
                          e.preventDefault();
                          action(async () => {
                            await api(root + "/drivers", "POST", driverForm);
                            setDriverForm({ name: "", capacity: 100 });
                            await load();
                            setNotice("Driver registered.");
                          });
                        }}
                      >
                        <label>
                          Name
                          <input
                            required
                            maxLength={100}
                            value={driverForm.name}
                            onChange={(e) =>
                              setDriverForm({
                                ...driverForm,
                                name: e.target.value,
                              })
                            }
                          />
                        </label>
                        <label>
                          Capacity units
                          <input
                            required
                            type="number"
                            min="0.01"
                            max="1000000"
                            step="0.01"
                            value={driverForm.capacity}
                            onChange={(e) =>
                              setDriverForm({
                                ...driverForm,
                                capacity: Number(e.target.value),
                              })
                            }
                          />
                        </label>
                        <button disabled={busy}>Register driver</button>
                      </form>
                    )}
                    <section className="driver-grid">
                      {drivers.map((d) => (
                        <article className="panel" key={d.id}>
                          <span className="avatar">{d.name[0]}</span>
                          <h2>{d.name}</h2>
                          <p>{d.capacity} load units capacity</p>
                          <small className="mono">{d.id}</small>
                        </article>
                      ))}
                    </section>
                  </>
                )}
                {tab === "Audit history" && isAdmin && (
                  <section className="panel">
                    <h2>Accountable changes</h2>
                    <p>
                      Server-recorded events. Application code cannot edit or
                      delete these rows.
                    </p>
                    <ol className="timeline">
                      {audit.map((a) => (
                        <li key={a.id}>
                          <span className="mono">
                            #{a.id} · {new Date(a.at).toLocaleString()}
                          </span>
                          <strong>{a.action}</strong>
                          <span>Actor: {a.actor}</span>
                          <small className="mono">Entity: {a.entity}</small>
                          <small className="mono">{a.detail}</small>
                        </li>
                      ))}
                    </ol>
                    <button
                      className="secondary"
                      disabled={busy || audit.length === 0}
                      onClick={() => action(() => history(true))}
                    >
                      Load next events
                    </button>
                  </section>
                )}
                {tab === "Team access" && isAdmin && (
                  <TeamAccess key={tenant} root={root} actor={mode === "local-demo" ? "local-owner" : user?.uid}
                    api={api} busy={busy} action={action} onAccessChanged={refreshMembership} onNotice={setNotice} />
                )}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Operations />);
