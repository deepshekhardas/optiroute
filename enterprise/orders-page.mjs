export const orderPageSize = 50;

export async function fetchOrdersPage(api, root, offset) {
  const rows = await api(root + "/orders?limit=" + (orderPageSize + 1) + "&offset=" + offset);
  return { orders: rows.slice(0, orderPageSize), hasNext: rows.length > orderPageSize };
}
