import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new Problem(status, message); };
const text = (value, name, max = 160) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400, `Invalid ${name}`);
  return value.trim();
};
const number = (value, name) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1000000) fail(400, `Invalid ${name}`);
  return value;
};
export const schemaVersion = 2;
const workspaceLimit = 3;
const inviteLifetime = 7 * 24 * 60 * 60 * 1000;
const roleNames = ['admin','dispatcher','viewer'];
const hash = value => createHash('sha256').update(value).digest('hex');
const emailAddress = value => {
  const email = text(value,'email',254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400,'Invalid email');
  return email;
};
const inviteHash = token => {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail(404,'Invitation not found');
  return hash(token);
};

export function openStore(filename = ':memory:', { now = Date.now } = {}) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL');
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > schemaVersion) throw new Error('Database schema is newer than this service');
    if (version < 1) db.exec(`
    CREATE TABLE IF NOT EXISTS tenants(id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS members(tenant TEXT REFERENCES tenants(id), uid TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','dispatcher','viewer')), PRIMARY KEY(tenant,uid)) STRICT;
    CREATE TABLE IF NOT EXISTS drivers(id TEXT NOT NULL, tenant TEXT REFERENCES tenants(id), name TEXT NOT NULL,
      capacity REAL NOT NULL CHECK(capacity > 0), PRIMARY KEY(tenant,id)) STRICT;
    CREATE TABLE IF NOT EXISTS orders(id TEXT NOT NULL, tenant TEXT REFERENCES tenants(id), client TEXT NOT NULL,
      address TEXT NOT NULL, volume REAL NOT NULL CHECK(volume > 0), driver TEXT,
      status TEXT NOT NULL CHECK(status IN ('queued','assigned','in_transit','delivered','cancelled')),
      version INTEGER NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL,
      PRIMARY KEY(tenant,id), FOREIGN KEY(tenant,driver) REFERENCES drivers(tenant,id)) STRICT;
    CREATE INDEX IF NOT EXISTS order_listing ON orders(tenant,created,id);
    CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, tenant TEXT REFERENCES tenants(id),
      actor TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL, detail TEXT NOT NULL, at TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS audit_listing ON audit(tenant,id);
    CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
    CREATE TABLE IF NOT EXISTS requests(tenant TEXT REFERENCES tenants(id), actor TEXT NOT NULL, key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(tenant,actor,key)) STRICT;
    PRAGMA user_version=1;`);
    if (version < 2) db.exec(`
      ALTER TABLE members ADD COLUMN email TEXT;
      CREATE INDEX members_by_user ON members(uid,tenant);
      CREATE TABLE workspace_creations(
        uid TEXT NOT NULL, request_key TEXT NOT NULL, tenant TEXT NOT NULL REFERENCES tenants(id),
        PRIMARY KEY(uid,request_key)
      ) STRICT;
      CREATE TABLE invitations(
        id TEXT PRIMARY KEY, tenant TEXT NOT NULL REFERENCES tenants(id), email TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin','dispatcher','viewer')),
        token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        revoked_at INTEGER, accepted_at INTEGER, accepted_uid TEXT
      ) STRICT;
      CREATE INDEX invitations_by_workspace ON invitations(tenant,created_at,id);
      CREATE INDEX invitations_by_recipient ON invitations(tenant,email);
      PRAGMA user_version=2;`);
    db.exec(`CREATE INDEX IF NOT EXISTS audit_by_record ON audit(tenant,entity,id);
      CREATE INDEX IF NOT EXISTS orders_by_driver ON orders(tenant,driver,status);
      COMMIT;`);
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const audit = (tenant, uid, action, entity, detail = {}) => db.prepare('INSERT INTO audit(tenant,actor,action,entity,detail,at) VALUES(?,?,?,?,?,?)')
    .run(tenant,uid,action,entity,JSON.stringify(detail),new Date().toISOString());
  const requireRole = (tenant, uid, write = false, admin = false) => {
    const member = db.prepare('SELECT role FROM members WHERE tenant=? AND uid=?').get(tenant,uid);
    if (!member || (write && member.role === 'viewer') || (admin && member.role !== 'admin')) fail(403,'Access denied');
    return member.role;
  };
  const order = (tenant,id) => db.prepare('SELECT * FROM orders WHERE tenant=? AND id=?').get(tenant,id) || fail(404,'Order not found');
  const checkVersion = (row, version) => {
    if (!Number.isSafeInteger(version) || version < 1) fail(400,'A valid version is required');
    if (row.version !== version) fail(409,'Order changed. Refresh before retrying.');
  };
  const insertWorkspace = (tenant, name, uid, email = null) => {
    db.prepare('INSERT INTO tenants VALUES(?,?)').run(tenant,name);
    db.prepare('INSERT INTO members(tenant,uid,role,email) VALUES(?,?,?,?)').run(tenant,uid,'admin',email);
    audit(tenant,uid,'tenant.created',tenant);
    return {id:tenant,name,role:'admin'};
  };
  const activeInvitation = (token, email) => {
    const row = db.prepare(`SELECT i.*, t.name FROM invitations i
      JOIN tenants t ON t.id=i.tenant WHERE i.token_hash=?`).get(inviteHash(token));
    if (!row || row.email !== email) fail(404,'Invitation not found for this account');
    if (row.revoked_at !== null || row.expires_at <= now()) fail(410,'Invitation expired or revoked');
    return row;
  };
  const acceptedWorkspace = (row, uid) => {
    const member = db.prepare('SELECT role FROM members WHERE tenant=? AND uid=?').get(row.tenant,uid);
    if (row.accepted_uid !== uid || !member) fail(410,'Invitation was already used');
    return {id:row.tenant,name:row.name,role:member.role};
  };
  return {
    close: () => db.close(),
    // Trusted operator setup only; never expose provisioning as an unauthenticated HTTP route.
    provision(tenant, name, uid) {
      text(tenant,'tenant',100); text(name,'company',100); text(uid,'uid',128);
      return transaction(() => {
        if (db.prepare('SELECT id FROM tenants WHERE id=?').get(tenant)) fail(409,'Tenant already exists');
        return insertWorkspace(tenant,name,uid);
      });
    },
    createWorkspace(uid, email, input, requestKey) {
      const name = text(input?.name,'workspace name',100);
      const key = text(requestKey,'idempotency key',128);
      const verifiedEmail = emailAddress(email);
      return transaction(() => {
        const previous = db.prepare(`SELECT t.id,t.name,m.role FROM workspace_creations c
          JOIN tenants t ON t.id=c.tenant LEFT JOIN members m ON m.tenant=c.tenant AND m.uid=c.uid
          WHERE c.uid=? AND c.request_key=?`).get(uid,key);
        if (previous) {
          if (previous.name !== name) fail(409,'Idempotency key reused for a different workspace');
          if (!previous.role) fail(403,'Access denied');
          return {workspace:previous,replayed:true};
        }
        if (db.prepare('SELECT COUNT(*) AS total FROM workspace_creations WHERE uid=?').get(uid).total >= workspaceLimit)
          fail(409,'This account has reached the workspace creation limit');
        const workspace = insertWorkspace(randomUUID(),name,uid,verifiedEmail);
        db.prepare('INSERT INTO workspace_creations VALUES(?,?,?)').run(uid,key,workspace.id);
        return {workspace,replayed:false};
      });
    },
    tenants(uid) { return db.prepare('SELECT t.id,t.name,m.role FROM tenants t JOIN members m ON t.id=m.tenant WHERE m.uid=? ORDER BY t.name').all(uid); },
    members(tenant,uid) { requireRole(tenant,uid,false,true);return db.prepare('SELECT uid,role,email FROM members WHERE tenant=? ORDER BY COALESCE(email,uid)').all(tenant); },
    invitations(tenant,uid) {
      requireRole(tenant,uid,false,true);
      return db.prepare(`SELECT id,email,role,expires_at FROM invitations
        WHERE tenant=? AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at>?
        ORDER BY created_at DESC,id`).all(tenant,now());
    },
    invite(tenant,uid,input) {
      const email = emailAddress(input?.email);
      const role = input?.role;
      if (!roleNames.includes(role)) fail(400,'Invalid role');
      return transaction(() => {
        requireRole(tenant,uid,false,true);
        if (db.prepare('SELECT 1 FROM members WHERE tenant=? AND email=?').get(tenant,email))
          fail(409,'This email is already a workspace member');
        const createdAt = now();
        const activeCount = db.prepare(`SELECT COUNT(*) AS total FROM invitations
          WHERE tenant=? AND email<>? AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at>?`).get(tenant,email,createdAt).total;
        if (activeCount >= 50) fail(409,'Revoke an outstanding invitation before creating another');
        db.prepare(`UPDATE invitations SET revoked_at=?
          WHERE tenant=? AND email=? AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at>?`).run(createdAt,tenant,email,createdAt);
        const id = randomUUID(), token = randomBytes(32).toString('base64url'), expiresAt = createdAt + inviteLifetime;
        db.prepare(`INSERT INTO invitations(id,tenant,email,role,token_hash,created_at,expires_at)
          VALUES(?,?,?,?,?,?,?)`).run(id,tenant,email,role,hash(token),createdAt,expiresAt);
        audit(tenant,uid,'invite.created',id,{role});
        return {id,email,role,expires_at:expiresAt,token};
      });
    },
    revokeInvitation(tenant,uid,id) {
      return transaction(() => {
        requireRole(tenant,uid,false,true);
        const revokedAt = now();
        const result = db.prepare(`UPDATE invitations SET revoked_at=?
          WHERE id=? AND tenant=? AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at>?`).run(revokedAt,id,tenant,revokedAt);
        if (!result.changes) fail(404,'Pending invitation not found');
        audit(tenant,uid,'invite.revoked',id);
        return {revoked:true};
      });
    },
    inspectInvitation(uid,email,token) {
      const row = activeInvitation(token,emailAddress(email));
      if (row.accepted_uid) {
        const workspace = acceptedWorkspace(row,uid);
        return {name:workspace.name,role:workspace.role};
      }
      return {name:row.name,role:row.role};
    },
    acceptInvitation(uid,email,token) {
      const verifiedEmail = emailAddress(email);
      return transaction(() => {
        const row = activeInvitation(token,verifiedEmail);
        if (row.accepted_uid) return acceptedWorkspace(row,uid);
        db.prepare(`INSERT INTO members(tenant,uid,role,email) VALUES(?,?,?,?)
          ON CONFLICT(tenant,uid) DO UPDATE SET email=excluded.email`).run(row.tenant,uid,row.role,verifiedEmail);
        db.prepare('UPDATE invitations SET accepted_at=?,accepted_uid=? WHERE id=?').run(now(),uid,row.id);
        const workspace = acceptedWorkspace({...row,accepted_uid:uid},uid);
        audit(row.tenant,uid,'invite.accepted',row.id,{role:workspace.role});
        return workspace;
      });
    },
    removeMember(tenant,uid,target) {
      return transaction(()=>{
        requireRole(tenant,uid,false,true);
        const current=db.prepare('SELECT role FROM members WHERE tenant=? AND uid=?').get(tenant,target);
        if(!current)fail(404,'Member not found');
        if(current.role==='admin'&&db.prepare("SELECT COUNT(*) AS n FROM members WHERE tenant=? AND role='admin'").get(tenant).n<=1)fail(409,'The last admin cannot be removed');
        db.prepare('DELETE FROM members WHERE tenant=? AND uid=?').run(tenant,target);
        audit(tenant,uid,'member.removed',target);return {removed:true};
      });
    },
    member(tenant,uid,target,role) {
      text(target,'member UID',128);
      if (!roleNames.includes(role)) fail(400,'Invalid role');
      return transaction(() => {
        requireRole(tenant,uid,false,true);
        const current = db.prepare('SELECT role FROM members WHERE tenant=? AND uid=?').get(tenant,target);
        const admins = db.prepare("SELECT COUNT(*) AS n FROM members WHERE tenant=? AND role='admin'").get(tenant).n;
        if (current?.role === 'admin' && role !== 'admin' && admins <= 1) fail(409,'The last admin cannot be demoted');
        db.prepare('INSERT INTO members(tenant,uid,role) VALUES(?,?,?) ON CONFLICT(tenant,uid) DO UPDATE SET role=excluded.role').run(tenant,target,role);
        audit(tenant,uid,'member.role_changed',target,{role});
        return {uid:target,role};
      });
    },
    drivers(tenant,uid) { requireRole(tenant,uid); return db.prepare('SELECT id,name,capacity FROM drivers WHERE tenant=? ORDER BY name').all(tenant); },
    createDriver(tenant,uid,input) {
      const name=text(input.name,'driver name',100), capacity=number(input.capacity,'capacity');
      return transaction(() => {
        requireRole(tenant,uid,false,true);
        const id=randomUUID(); db.prepare('INSERT INTO drivers VALUES(?,?,?,?)').run(id,tenant,name,capacity);
        audit(tenant,uid,'driver.created',id,{capacity}); return {id,name,capacity};
      });
    },
    orders(tenant,uid,{limit=50,before}={}) {
      requireRole(tenant,uid);
      if (!Number.isSafeInteger(limit) || limit<1 || limit>100) fail(400,'Invalid page size');
      if (before !== undefined && (!Number.isSafeInteger(before)||before<0)) fail(400,'Invalid page offset');
      return db.prepare('SELECT * FROM orders WHERE tenant=? ORDER BY created DESC,id LIMIT ? OFFSET ?').all(tenant,limit,before||0);
    },
    orderDetails(tenant,uid,id) {
      const role = requireRole(tenant,uid);
      const row = order(tenant,id);
      const canAssign = role !== 'viewer' && ['queued','assigned'].includes(row.status);
      const drivers = db.prepare(`SELECT d.id,d.name,d.capacity,COALESCE(SUM(o.volume),0) AS activeLoad,
        COALESCE(SUM(CASE WHEN o.id<>? THEN o.volume ELSE 0 END),0) AS otherLoad
        FROM drivers d LEFT JOIN orders o ON o.tenant=d.tenant AND o.driver=d.id
        AND o.status IN ('assigned','in_transit')
        WHERE d.tenant=? AND (? OR d.id=?)
        GROUP BY d.id,d.name,d.capacity ORDER BY d.name,d.id`).all(row.id,tenant,Number(canAssign),row.driver);
      const assignedDriver = drivers.find(driver => driver.id === row.driver);
      const events = db.prepare(`SELECT a.id,a.action,a.at,
        json_extract(a.detail,'$.from') AS fromStatus,
        json_extract(a.detail,'$.to') AS toStatus, d.name AS driverName
        FROM audit a LEFT JOIN drivers d ON d.tenant=a.tenant AND d.id=json_extract(a.detail,'$.driver')
        WHERE a.tenant=? AND a.entity=? AND a.action IN ('order.created','order.assigned','order.status_changed')
        ORDER BY a.id DESC LIMIT 30`).all(tenant,row.id);
      return {
        order: row,
        assignedDriver: assignedDriver ? {
          id:assignedDriver.id,name:assignedDriver.name,capacity:assignedDriver.capacity,activeLoad:assignedDriver.activeLoad,
        } : null,
        driverOptions: canAssign ? drivers.map(driver => ({
          id:driver.id,name:driver.name,availableLoad:driver.capacity-driver.otherLoad,canFit:driver.otherLoad+row.volume<=driver.capacity,
        })) : [],
        events,
      };
    },
    createOrder(tenant,uid,input,key) {
      const clean={client:text(input.client,'client',100),address:text(input.address,'address',300),volume:number(input.volume,'volume')};
      text(key,'idempotency key',128);
      const fingerprint=createHash('sha256').update(JSON.stringify(clean)).digest('hex');
      return transaction(() => {
        requireRole(tenant,uid,true);
        const previous=db.prepare('SELECT * FROM requests WHERE tenant=? AND actor=? AND key=?').get(tenant,uid,key);
        if (previous) {
          if (previous.fingerprint !== fingerprint) fail(409,'Idempotency key reused for a different order');
          return {order:JSON.parse(previous.result),replayed:true};
        }
        const id=randomUUID(), at=new Date().toISOString();
        db.prepare("INSERT INTO orders VALUES(?,?,?,?,?,NULL,'queued',1,?,?)").run(id,tenant,clean.client,clean.address,clean.volume,at,at);
        const created=order(tenant,id);
        audit(tenant,uid,'order.created',id,{version:1});
        db.prepare('INSERT INTO requests VALUES(?,?,?,?,?)').run(tenant,uid,key,fingerprint,JSON.stringify(created));
        return {order:created,replayed:false};
      });
    },
    assign(tenant,uid,id,driverId,version) {
      text(driverId,'driver ID',100);
      return transaction(() => {
        requireRole(tenant,uid,true); const row=order(tenant,id); checkVersion(row,version);
        if (!['queued','assigned'].includes(row.status)) fail(409,'Only queued or assigned orders can be assigned');
        const driver=db.prepare('SELECT * FROM drivers WHERE tenant=? AND id=?').get(tenant,driverId);
        if (!driver) fail(404,'Driver not found');
        const load=db.prepare("SELECT COALESCE(SUM(volume),0) AS load FROM orders WHERE tenant=? AND driver=? AND status IN ('assigned','in_transit') AND id<>?").get(tenant,driverId,id).load;
        if (load+row.volume > driver.capacity) fail(409,'Driver capacity would be exceeded');
        db.prepare("UPDATE orders SET driver=?,status='assigned',version=version+1,updated=? WHERE tenant=? AND id=?").run(driverId,new Date().toISOString(),tenant,id);
        audit(tenant,uid,'order.assigned',id,{driver:driverId,version:version+1}); return order(tenant,id);
      });
    },
    transition(tenant,uid,id,status,version) {
      return transaction(() => {
        requireRole(tenant,uid,true); const row=order(tenant,id); checkVersion(row,version);
        const allowed={queued:['cancelled'],assigned:['in_transit','cancelled'],in_transit:['delivered'],delivered:[],cancelled:[]};
        if (!allowed[row.status].includes(status)) fail(409,'Invalid order status transition');
        db.prepare('UPDATE orders SET status=?,version=version+1,updated=? WHERE tenant=? AND id=?').run(status,new Date().toISOString(),tenant,id);
        audit(tenant,uid,'order.status_changed',id,{from:row.status,to:status,version:version+1}); return order(tenant,id);
      });
    },
    history(tenant,uid,after=0) {
      requireRole(tenant,uid,false,true);
      if (!Number.isSafeInteger(after)||after<0) fail(400,'Invalid audit cursor');
      return db.prepare('SELECT id,actor,action,entity,detail,at FROM audit WHERE tenant=? AND id>? ORDER BY id LIMIT 100').all(tenant,after);
    },
  };
}
