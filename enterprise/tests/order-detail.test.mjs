import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApi } from "../api.mjs";
import { openStore } from "../store.mjs";

test("order detail returns the scoped lifecycle and current dispatch capacity", async () => {
  const store = openStore();
  let server;
  try {
    store.provision("alpha","Alpha Dispatch","owner");
    store.provision("beta","Beta Dispatch","other");
    store.member("alpha","owner","viewer","viewer");
    store.member("alpha","owner","dispatcher","dispatcher");
    const driver = store.createDriver("alpha","owner",{ name:"Morgan",capacity:75 });
    const extraDriver = store.createDriver("alpha","owner",{ name:"Parker",capacity:30 });
    store.createDriver("beta","other",{ name:"Unrelated driver",capacity:100 });
    const order = store.createOrder("alpha","dispatcher",{ client:"Workshop",address:"Main gate",volume:35 },"target").order;
    const extra = store.createOrder("alpha","dispatcher",{ client:"Bakery",address:"Side gate",volume:20 },"extra").order;
    store.assign("alpha","dispatcher",extra.id,driver.id,1);

    server = createApi({ store,origin:"http://127.0.0.1",verifyToken:async token => ({ uid:token }) }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const origin = "http://127.0.0.1:"+server.address().port;
    const url = origin+"/api/tenants/alpha/orders/"+order.id;
    const read = (target,token) => fetch(target,{ headers:token ? { Authorization:"Bearer "+token } : {} });
    assert.equal((await read(url)).status,401);
    assert.equal((await read(url,"other")).status,403);
    assert.equal((await read(url.replace("/alpha/","/beta/"),"other")).status,404);

    const queued = await (await read(url,"dispatcher")).json();
    assert.equal(queued.assignedDriver,null);
    assert.deepEqual(queued.driverOptions,[
      { id:driver.id,name:"Morgan",availableLoad:55,canFit:true },
      { id:extraDriver.id,name:"Parker",availableLoad:30,canFit:false },
    ]);
    assert.deepEqual(queued.events.map(event => event.action),["order.created"]);
    const viewerQueued = await (await read(url,"viewer")).json();
    assert.deepEqual(viewerQueued.driverOptions,[]);

    store.assign("alpha","dispatcher",order.id,driver.id,1);
    const assigned = await (await read(url,"dispatcher")).json();
    assert.deepEqual(assigned.assignedDriver,{ ...driver,activeLoad:55 });
    assert.equal(assigned.driverOptions.find(option => option.id === driver.id).availableLoad,55);
    assert.equal(assigned.events[0].driverName,"Morgan");

    store.transition("alpha","dispatcher",order.id,"in_transit",2);
    store.transition("alpha","dispatcher",order.id,"delivered",3);
    const delivered = await (await read(url,"viewer")).json();
    assert.equal(delivered.order.status,"delivered");
    assert.equal(delivered.assignedDriver.activeLoad,20);
    assert.deepEqual(delivered.driverOptions,[]);
    assert.deepEqual(delivered.events.map(event => event.toStatus),["delivered","in_transit",null,null]);
    assert.equal(delivered.events.some(event => "actor" in event || "detail" in event),false);
    assert.equal((await read(origin+"/api/tenants/alpha/audit","viewer")).status,403);
  } finally {
    if (server) {
      const closed = once(server,"close");
      server.close();
      await closed;
    }
    store.close();
  }
});
