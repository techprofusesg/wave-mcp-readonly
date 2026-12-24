import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMock } from "./mock-wave.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverJs = path.join(here, "..", "dist", "index.js");

let mock;
before(async () => { mock = await startMock(); });
after(async () => { await mock.close(); });

const baseEnv = () => ({ WAVE_ACCESS_TOKEN: "valid-token", WAVE_BUSINESS_ID: "biz-1", WAVE_API_URL: mock.url });

async function connect(env) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [serverJs], env: { ...env }, stderr: "pipe" });
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

const text = (result) => result.content[0].text;

test("lists the five read-only tools, all marked readOnlyHint", async () => {
  const client = await connect(baseEnv());
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["get_invoice", "list_accounts", "list_businesses", "list_customers", "list_invoices"]);
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
  await client.close();
});

test("list_businesses and list_invoices send query operations with filters", async () => {
  const client = await connect(baseEnv());
  const biz = JSON.parse(text(await client.callTool({ name: "list_businesses", arguments: {} })));
  assert.equal(biz.businesses[0].id, "biz-1");
  assert.equal(biz.businesses[0].currency, "USD");

  const res = await client.callTool({ name: "list_invoices", arguments: { status: "OVERDUE", page_size: 5, customer_id: "cust-1" } });
  const data = JSON.parse(text(res));
  assert.equal(data.invoices[0].invoiceNumber, "1001");
  assert.deepEqual(data.invoices[0].total, { value: "110.00", currency: "USD" });
  assert.equal(data.invoices[0].internalNotes, undefined);
  const call = mock.calls.find((c) => c.op === "ListInvoices");
  assert.ok(call);
  assert.equal(call.auth, "Bearer valid-token");
  assert.equal(call.vars.businessId, "biz-1");
  assert.equal(call.vars.status, "OVERDUE");
  assert.equal(call.vars.pageSize, 5);
  assert.equal(call.vars.customerId, "cust-1");
  await client.close();
});

test("get_invoice, list_customers and list_accounts work", async () => {
  const client = await connect(baseEnv());
  const inv = JSON.parse(text(await client.callTool({ name: "get_invoice", arguments: { invoice_id: "inv-1" } })));
  assert.equal(inv.items[0].product.name, "Consulting");
  assert.equal(inv.items[0].unitPrice, "55.00");

  const missing = await client.callTool({ name: "get_invoice", arguments: { invoice_id: "nope" } });
  assert.equal(missing.isError, true);
  assert.match(text(missing), /not found/);

  const customers = JSON.parse(text(await client.callTool({ name: "list_customers", arguments: { email: "customer@example.com" } })));
  assert.equal(customers.customers[0].id, "cust-1");

  const accounts = JSON.parse(text(await client.callTool({ name: "list_accounts", arguments: { types: ["INCOME"] } })));
  assert.equal(accounts.accounts[0].name, "Sales");
  assert.deepEqual(mock.calls.find((c) => c.op === "ListAccounts").vars.types, ["INCOME"]);
  await client.close();
});

test("every document sent to Wave is a single read-only query, never a mutation", async () => {
  const client = await connect(baseEnv());
  for (const [name, args] of [["list_businesses", {}], ["list_invoices", {}], ["get_invoice", { invoice_id: "inv-1" }], ["list_customers", {}], ["list_accounts", {}]]) {
    await client.callTool({ name, arguments: args });
  }
  assert.ok(mock.calls.length >= 5);
  for (const c of mock.calls) {
    assert.match(c.query.trim(), /^query\b/, c.op);
    assert.doesNotMatch(c.query, /\b(mutation|subscription)\b/i, c.op);
  }
  await client.close();
});

test("invalid invoice id is rejected before any request", async () => {
  const client = await connect(baseEnv());
  const before = mock.calls.length;
  const res2 = await client.callTool({ name: "get_invoice", arguments: { invoice_id: "inv 1 { mutation }" } });
  assert.equal(res2.isError, true);
  assert.equal(mock.calls.length, before);
  await client.close();
});

test("invalid token returns a clear error", async () => {
  const client = await connect({ ...baseEnv(), WAVE_ACCESS_TOKEN: "bad-token" });
  const res = await client.callTool({ name: "list_customers", arguments: {} });
  assert.equal(res.isError, true);
  assert.match(text(res), /WAVE_ACCESS_TOKEN/);
  await client.close();
});

test("the query guard refuses mutations, subscriptions and batched operations", async () => {
  const { assertReadOnlyQuery } = await import(pathToFileURL(path.join(here, "..", "dist", "wave.js")).href);
  assert.doesNotThrow(() => assertReadOnlyQuery("query A { businesses { edges { node { id } } } }"));
  assert.doesNotThrow(() => assertReadOnlyQuery("{ businesses { edges { node { id } } } }"));
  assert.doesNotThrow(() => assertReadOnlyQuery('query A { x(note: "mutation") }'));
  assert.doesNotThrow(() => assertReadOnlyQuery("# mutation comment\nquery A { x }"));
  for (const bad of [
    "mutation M { invoiceDelete(input: {}) { didSucceed } }",
    "subscription S { x }",
    "query A { x } mutation M { y }",
    "query A { x } query B { y }",
    "",
  ]) {
    assert.throws(() => assertReadOnlyQuery(bad), /Refused/, bad);
  }
});
