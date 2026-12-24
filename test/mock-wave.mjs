// Local mock of the Wave GraphQL API. Test use only. All values are made up.
import http from "node:http";

const usd = (value) => ({ value, currency: { code: "USD", symbol: "$" } });

const invoice = {
  id: "inv-1", status: "OVERDUE", invoiceNumber: "1001", invoiceDate: "2026-01-01", dueDate: "2026-01-31",
  customer: { id: "cust-1", name: "Example Customer" }, currency: { code: "USD" },
  total: usd("110.00"), amountDue: usd("110.00"), amountPaid: usd("0.00"),
};

export async function startMock() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { body = {}; }
      const q = String(body.query ?? "");
      const vars = body.variables ?? {};
      const op = (q.match(/query\s+(\w+)/) ?? [])[1] ?? "";
      calls.push({ method: req.method ?? "", path: url.pathname, op, query: q, vars, auth: req.headers.authorization });
      const send = (status, b) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(b));
      };

      if (req.headers.authorization !== "Bearer valid-token") return send(401, { errors: [{ message: "Unauthorized" }] });
      if (/\bmutation\b/.test(q)) return send(200, { data: { ok: true } });

      const pageInfo = { currentPage: vars.page ?? 1, totalPages: 1, totalCount: 1 };
      switch (op) {
        case "ListBusinesses":
          return send(200, { data: { businesses: { pageInfo, edges: [{ node: { id: "biz-1", name: "Example Business", isPersonal: false, isArchived: false, currency: { code: "USD" } } }] } } });
        case "ListInvoices":
          if (vars.businessId !== "biz-1") return send(200, { data: { business: null } });
          return send(200, { data: { business: { id: "biz-1", invoices: { pageInfo, edges: [{ node: { ...invoice, status: vars.status ?? invoice.status, internalNotes: "hidden" } }] } } } });
        case "GetInvoice":
          if (vars.invoiceId !== "inv-1") return send(200, { data: { business: { id: "biz-1", invoice: null } } });
          return send(200, { data: { business: { id: "biz-1", invoice: { ...invoice, memo: "Thanks", items: [{ product: { id: "p-1", name: "Consulting" }, description: "Hours", quantity: "2", unitPrice: "55.00", total: usd("110.00") }] } } } });
        case "ListCustomers":
          return send(200, { data: { business: { id: "biz-1", customers: { pageInfo, edges: [{ node: { id: "cust-1", name: "Example Customer", email: vars.email ?? "customer@example.com", outstandingAmount: usd("110.00"), overdueAmount: usd("110.00") } }] } } } });
        case "ListAccounts":
          return send(200, { data: { business: { id: "biz-1", accounts: { pageInfo, edges: [{ node: { id: "acc-1", name: "Sales", displayId: "4000", type: { name: "Income", value: (vars.types ?? ["INCOME"])[0] }, subtype: { name: "Income", value: "INCOME" } } }] } } } });
        default:
          return send(200, { errors: [{ message: "Unknown operation" }] });
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return { url: `http://127.0.0.1:${port}/graphql/public`, calls, close: () => new Promise((r) => server.close(() => r())) };
}
