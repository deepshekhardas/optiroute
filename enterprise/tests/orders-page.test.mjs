import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchOrdersPage, orderPageSize } from "../orders-page.mjs";

test("orders have a next page only when a lookahead row exists", async () => {
  const root = "/tenants/sample";
  const fixtures = Array.from({ length: orderPageSize + 1 }, (_, index) => ({ id: index + 1 }));
  const firstPath = root + "/orders?limit=" + (orderPageSize + 1) + "&offset=0";
  const finalFull = await fetchOrdersPage(async (path) => {
    assert.equal(path, firstPath);
    return fixtures.slice(0, orderPageSize);
  }, root, 0);
  assert.equal(finalFull.orders.length, orderPageSize);
  assert.equal(finalFull.hasNext, false);

  const firstOfTwo = await fetchOrdersPage(async (path) => {
    assert.equal(path, firstPath);
    return fixtures;
  }, root, 0);
  assert.equal(firstOfTwo.orders.length, orderPageSize);
  assert.equal(firstOfTwo.hasNext, true);

  const last = await fetchOrdersPage(async (path) => {
    assert.equal(path, root + "/orders?limit=" + (orderPageSize + 1) + "&offset=" + orderPageSize);
    return fixtures.slice(orderPageSize);
  }, root, orderPageSize);
  assert.deepEqual(last, { orders: [{ id: 51 }], hasNext: false });
});
