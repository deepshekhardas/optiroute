import { type FormEvent, useEffect, useRef, useState } from "react";
import { Copy, LogIn, Plus } from "lucide-react";

export type Role = "viewer" | "dispatcher" | "admin";
export type Workspace = { id: string; name: string; role: Role };
export type Api = (path: string, method?: string, body?: unknown, key?: string) => Promise<any>;
type Member = { uid: string; email: string | null; role: Role };
type Invite = { id: string; email: string; role: Role; expires_at: number };
type RunAction = (work: () => Promise<void>) => Promise<void>;

const roles: Role[] = ["viewer", "dispatcher", "admin"];
const roleLabel: Record<Role, string> = { viewer:"Viewer", dispatcher:"Dispatcher", admin:"Admin" };

export function SignInPanel({ hasInvitation, busy, onSignIn }: {
  hasInvitation: boolean; busy: boolean; onSignIn: () => void;
}) {
  return (
    <section className="access-panel panel">
      <h1>{hasInvitation ? "You’re invited to OptiRoute" : "Sign in to OptiRoute"}</h1>
      <p>{hasInvitation
        ? "Continue with the Google account that received your invitation."
        : "Manage orders, drivers and delivery changes in your company workspace."}</p>
      <button type="button" className="button google-signin" disabled={busy} onClick={onSignIn}>
        <LogIn size={18} aria-hidden />{busy ? "Opening Google sign-in…" : "Continue with Google"}
      </button>
    </section>
  );
}

export function CreateWorkspace({ busy, action, api, onCreated, onCancel, primaryHeading = false }: {
  busy: boolean; action: RunAction; api: Api;
  onCreated: (workspace: Workspace) => void; onCancel?: () => void; primaryHeading?: boolean;
}) {
  const [name, setName] = useState("");
  const attempt = useRef<{ name: string; key: string } | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    action(async () => {
      const workspaceName = name.trim();
      if (attempt.current?.name !== workspaceName) {
        attempt.current = { name: workspaceName, key: crypto.randomUUID() };
      }
      const { workspace } = await api("/tenants", "POST", { name: workspaceName }, attempt.current.key);
      onCreated(workspace);
    });
  }

  return (
    <section className="access-panel panel">
      <span className="access-label">Workspace setup</span>
      {primaryHeading ? <h1>Create a workspace</h1> : <h2>Create a workspace</h2>}
      <p>Start with your company name. You can add drivers and invite your dispatch team next.</p>
      <form className="access-form" onSubmit={submit}>
        <label>Workspace name
          <input autoComplete="organization" required maxLength={100} value={name}
            onChange={(event) => setName(event.target.value)} placeholder="Your company" disabled={busy} />
        </label>
        <div className="access-actions">
          <button className="button" disabled={busy || !name.trim()}><Plus size={16} aria-hidden /> Create workspace</button>
          {onCancel && <button className="secondary" type="button" disabled={busy} onClick={onCancel}>Cancel</button>}
        </div>
      </form>
    </section>
  );
}

export function JoinWorkspace({ token, busy, action, api, onJoined, onDismiss, primaryHeading = false }: {
  token: string; busy: boolean; action: RunAction; api: Api;
  onJoined: (workspace: Workspace) => void; onDismiss: () => void; primaryHeading?: boolean;
}) {
  const [preview, setPreview] = useState<{ name: string; role: Role } | null>(null);
  const title = preview ? `Join ${preview.name}` : "Review your invitation";

  return (
    <section className="access-panel panel">
      <span className="access-label">Workspace invitation</span>
      {primaryHeading ? <h1>{title}</h1> : <h2>{title}</h2>}
      <p>{preview
        ? `You’ll join as ${roleLabel[preview.role].toLowerCase()}.`
        : "Confirm the account, company and access level before joining."}</p>
      <div className="access-actions">
        {preview ? (
          <button className="button" disabled={busy} type="button" onClick={() => action(async () => {
            const workspace = await api("/invitations/accept", "POST", { token });
            onJoined(workspace);
          })}>Join workspace</button>
        ) : (
          <button className="button" disabled={busy} type="button" onClick={() => action(async () => {
            setPreview(await api("/invitations/inspect", "POST", { token }));
          })}>Review invitation</button>
        )}
        <button className="secondary" disabled={busy} type="button" onClick={onDismiss}>Dismiss</button>
      </div>
    </section>
  );
}

export function TeamAccess({ root, actor, api, busy, refreshVersion, action, onAccessChanged, onNotice }: {
  root: string; actor?: string; api: Api; busy: boolean; refreshVersion: number; action: RunAction;
  onAccessChanged: () => Promise<boolean>; onNotice: (text: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("dispatcher");
  const [team, setTeam] = useState<{ members: Member[]; invites: Invite[] } | null>(null);
  const [inviteLink, setInviteLink] = useState<{ id: string; url: string; email: string } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([api(root + "/members"), api(root + "/invitations")])
      .then(([members, invites]) => {
        if (active) {
          setLoadError("");
          setTeam({ members, invites });
        }
      })
      .catch((error: Error) => {
        if (active) setLoadError(error.message);
      });
    return () => { active = false; };
  }, [api, root, reload, refreshVersion]);

  function createInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    action(async () => {
      const invite = await api(root + "/invitations", "POST", { email, role });
      setInviteLink({ id: invite.id, email: invite.email, url: "/" + "#invite=" + invite.token });
      setEmail("");
      setReload((value) => value + 1);
    });
  }

  function changeRole(member: Member, newRole: Role) {
    action(async () => {
      await api(root + "/members/" + encodeURIComponent(member.uid), "PUT", { role: newRole });
      if (await onAccessChanged()) setReload((value) => value + 1);
      onNotice("Team role updated.");
    });
  }

  function revokeMember(member: Member) {
    if (!window.confirm("Revoke access for this workspace member?")) return;
    action(async () => {
      await api(root + "/members/" + encodeURIComponent(member.uid), "DELETE");
      if (await onAccessChanged()) setReload((value) => value + 1);
      onNotice("Workspace access revoked.");
    });
  }

  const admins = team?.members.filter((member) => member.role === "admin").length;
  const link = inviteLink && new URL(inviteLink.url, window.location.origin).href;

  return (
    <>
      <section className="panel team-panel">
        <h2>Invite a teammate</h2>
        <p>Share the link directly with the recipient. It expires in seven days.</p>
        <form className="form-row" onSubmit={createInvite}>
          <label>Email address
            <input type="email" required maxLength={254} placeholder="teammate@company.com" value={email}
              disabled={busy} onChange={(event) => setEmail(event.target.value)} />
          </label>
          <label>Workspace role
            <select value={role} disabled={busy} onChange={(event) => setRole(event.target.value as Role)}>
              {roles.map((item) => <option value={item} key={item}>{roleLabel[item]}</option>)}
            </select>
          </label>
          <button className="button" disabled={busy}><Plus size={16} aria-hidden /> Create invite link</button>
        </form>
        {link && inviteLink && (
          <div className="invite-result">
            <label>Invite link for {inviteLink.email}
              <input value={link} readOnly onFocus={(event) => event.target.select()} />
            </label>
            <button type="button" className="secondary" onClick={() => action(async () => {
              await navigator.clipboard.writeText(link);
              onNotice("Invitation link copied.");
            })}><Copy size={16} aria-hidden /> Copy link</button>
          </div>
        )}
      </section>
      {loadError && <p role="alert" className="error">{loadError} <button className="secondary" type="button" onClick={() => setReload((value) => value + 1)}>Retry</button></p>}
      {!team && !loadError && <p role="status">Loading team access…</p>}
      {team && (
        <>
          <section className="panel team-panel">
            <h2>Current members</h2>
            <p>Viewers read records. Dispatchers manage orders. Admins also manage drivers, team access and audit history.</p>
            {team.members.map((member) => {
              const lastAdmin = member.role === "admin" && admins === 1;
              return (
                <div className="team-member" key={member.uid}>
                  <span>{member.email || member.uid}{member.uid === actor && <small> · You</small>}</span>
                  <select aria-label={`Role for ${member.email || member.uid}`} value={member.role}
                    disabled={busy || lastAdmin} onChange={(event) => changeRole(member, event.target.value as Role)}>
                    {roles.map((item) => <option key={item} value={item}>{roleLabel[item]}</option>)}
                  </select>
                  <button className="secondary" disabled={busy || lastAdmin} type="button"
                    onClick={() => revokeMember(member)}>Revoke access</button>
                </div>
              );
            })}
            {admins === 1 && <p>The only admin stays active until you add another admin.</p>}
          </section>
          <section className="panel team-panel">
            <h2>Pending invitations</h2>
            {team.invites.length === 0 && <p>No invitations are waiting for acceptance.</p>}
            {team.invites.map((invite) => (
              <div className="team-member" key={invite.id}>
                <span>{invite.email}<small>{roleLabel[invite.role]} · Expires {new Date(invite.expires_at).toLocaleDateString()}</small></span>
                <button className="secondary" disabled={busy} type="button" onClick={() => action(async () => {
                  await api(root + "/invitations/" + encodeURIComponent(invite.id), "DELETE");
                  if (inviteLink?.id === invite.id) setInviteLink(null);
                  setReload((value) => value + 1);
                  onNotice("Invitation revoked.");
                })}>Revoke invite</button>
              </div>
            ))}
          </section>
        </>
      )}
    </>
  );
}
