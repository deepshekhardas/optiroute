import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApi } from '../api.mjs';
import { openStore, Problem } from '../store.mjs';

const refused = status => error => error instanceof Problem && error.status === status;

test('schema migration preserves existing orders, memberships and audit', () => {
  const directory = mkdtempSync(join(tmpdir(),'optiroute-v1-'));
  const file = join(directory,'workspace.sqlite');
  let store = openStore(file);
  try {
    store.provision('old','Existing company','owner');
    store.createOrder('old','owner',{ client:'Client',address:'Depot',volume:2 },'order-1');
    store.close();
    store = null;
    const db = new DatabaseSync(file);
    try {
      db.exec(`DROP TABLE invitations;
        DROP TABLE workspace_creations;
        DROP INDEX members_by_user;
        ALTER TABLE members DROP COLUMN email;
        PRAGMA user_version=1;`);
    } finally { db.close(); }

    store = openStore(file);
    assert.equal(store.orders('old','owner')[0].client,'Client');
    assert.equal(store.history('old','owner').length,2);
    assert.equal(store.members('old','owner')[0].email,null);
    assert.equal(store.invite('old','owner',{ email:'team@example.com',role:'viewer' }).role,'viewer');
  } finally {
    store?.close();
    rmSync(directory,{recursive:true,force:true});
  }
});

test('workspace creation is retry-safe, limited, and isolated to its creator', () => {
  const store = openStore();
  try {
    const create = (name,key) => store.createWorkspace('owner','owner@example.com',{ name },key);
    const first = create(' New company ','first');
    assert.equal(first.workspace.role,'admin');
    assert.equal(first.workspace.name,'New company');
    assert.equal(first.replayed,false);
    const retry = create('New company','first');
    assert.equal(retry.workspace.id,first.workspace.id);
    assert.equal(retry.replayed,true);
    assert.throws(() => create('Another company','first'),refused(409));
    assert.throws(() => store.orders(first.workspace.id,'stranger'),refused(403));
    assert.equal(store.tenants('stranger').length,0);
    create('Second','second');
    create('Third','third');
    assert.throws(() => create('Fourth','fourth'),refused(409));
    assert.equal(store.history(first.workspace.id,'owner').length,1);
  } finally { store.close(); }
});

test('invites are company-scoped, email-bound and cannot restore removed access', () => {
  const store = openStore();
  try {
    store.provision('alpha','Alpha','owner');
    store.provision('beta','Beta','other');
    const invite = store.invite('alpha','owner',{ email:'Dispatcher@Example.com',role:'dispatcher' });
    assert.equal(store.invitations('alpha','owner')[0].token,undefined);
    assert.throws(() => store.revokeInvitation('beta','other',invite.id),refused(404));
    assert.throws(() => store.inspectInvitation('other','other@example.com',invite.token),refused(404));
    assert.equal(store.inspectInvitation('dispatcher','dispatcher@example.com',invite.token).name,'Alpha');
    const joined = store.acceptInvitation('dispatcher','dispatcher@example.com',invite.token);
    assert.equal(joined.role,'dispatcher');
    assert.deepEqual(store.acceptInvitation('dispatcher','dispatcher@example.com',invite.token),joined);
    assert.throws(() => store.acceptInvitation('another-uid','dispatcher@example.com',invite.token),refused(410));
    assert.equal(store.history('alpha','owner').filter(event => event.action==='invite.accepted').length,1);
    assert.equal(store.invitations('alpha','owner').length,0);
    assert.equal(store.orders('alpha','dispatcher').length,0);
    assert.throws(() => store.orders('beta','dispatcher'),refused(403));
    assert.throws(() => store.invite('alpha','dispatcher',{ email:'other@example.com',role:'admin' }),refused(403));
    store.removeMember('alpha','owner','dispatcher');
    assert.throws(() => store.acceptInvitation('dispatcher','dispatcher@example.com',invite.token),refused(410));
    assert.throws(() => store.orders('alpha','dispatcher'),refused(403));
  } finally { store.close(); }
});

test('expired, superseded, and revoked invitations cannot enroll members', () => {
  let now=Date.now();
  const store = openStore(':memory:',{ now:() => now });
  try {
    store.provision('alpha','Alpha','owner');
    const input = { email:'team@example.com',role:'viewer' };
    const superseded = store.invite('alpha','owner',input);
    const revoked = store.invite('alpha','owner',input);
    assert.throws(() => store.acceptInvitation('member',input.email,superseded.token),refused(410));
    store.revokeInvitation('alpha','owner',revoked.id);
    assert.throws(() => store.acceptInvitation('member',input.email,revoked.token),refused(410));
    const expired = store.invite('alpha','owner',input);
    now = expired.expires_at;
    assert.equal(store.invitations('alpha','owner').length,0);
    assert.throws(() => store.acceptInvitation('member',input.email,expired.token),refused(410));
    assert.equal(store.tenants('member').length,0);
  } finally { store.close(); }
});

test('HTTP supports account-to-workspace and invite-to-dispatch with verified identities', async () => {
  const store = openStore();
  const origin = 'http://127.0.0.1';
  const accounts = {
    owner:{ uid:'creator',email:'owner@example.com',email_verified:true },
    recipient:{ uid:'dispatch',email:'dispatch@example.com',email_verified:true },
    unverified:{ uid:'unverified',email:'dispatch@example.com',email_verified:false },
  };
  const server = createApi({ store,origin,selfServe:true,verifyToken:async token => accounts[token] }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = origin + ':' + server.address().port;
  const request = (path,actor,method='GET',payload,key) => fetch(base+'/api'+path,{
    method,headers:{
      ...(actor && { Authorization:'Bearer '+actor }),
      ...(payload && { 'Content-Type':'application/json' }),
      ...(key && { 'Idempotency-Key':key }),
    },body:payload && JSON.stringify(payload),
  });
  try {
    assert.equal((await request('/tenants',null,'POST',{ name:'Company' },'create')).status,401);
    assert.equal((await request('/tenants','unverified','POST',{ name:'Company' },'create')).status,403);
    const created = await request('/tenants','owner','POST',{ name:'Company' },'create');
    assert.equal(created.status,201);
    const { workspace } = await created.json();
    const root = '/tenants/'+workspace.id;
    const invite = await request(root+'/invitations','owner','POST',{ email:'dispatch@example.com',role:'dispatcher' });
    assert.equal(invite.status,201);
    assert.equal(invite.headers.get('cache-control'),'no-store');
    const { token } = await invite.json();
    assert.equal((await request('/invitations/accept','unverified','POST',{ token })).status,403);
    assert.equal((await request('/invitations/inspect','recipient','POST',{ token })).status,200);
    assert.equal((await request(root+'/orders','recipient')).status,403);
    assert.equal((await request('/invitations/accept','recipient','POST',{ token })).status,200);
    assert.equal((await request(root+'/orders','recipient','POST',{ client:'Sample',address:'Depot',volume:1 },'order')).status,201);
    assert.equal((await request(root+'/invitations','recipient')).status,403);
  } finally {
    const closed=once(server,'close');
    server.close();
    await closed;
    store.close();
  }
});
