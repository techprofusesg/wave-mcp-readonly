#!/usr/bin/env node
/**
 * wave-mcp-readonly
 * A read-only Model Context Protocol (MCP) server for Wave accounting.
 * Built and maintained by TechProfuse: https://tp.io/partners/claude/
 *
 * Exposes only read tools (GraphQL "query" operations on the Wave API; mutations are refused):
 *   list_businesses, list_invoices, get_invoice, list_customers, list_accounts
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig, WaveClient, WaveApiError } from "./wave.js";

const VERSION = "0.1.0";

let client: WaveClient;
try {
  client = new WaveClient(loadConfig());
} catch (err) {
  // Never print secrets; only the configuration message.
  console.error(`[wave-mcp-readonly] ${(err as Error).message}`);
  process.exit(1);
}

const server = new McpServer({ name: "wave-mcp-readonly", version: VERSION });

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type Obj = Record<string, unknown>;

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(err: unknown): ToolResult {
  const msg = err instanceof WaveApiError || err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
}

function obj(v: unknown): Obj {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
}

function pick(o: Obj, keys: string[]): Obj {
  const out: Obj = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

function nodes(connection: unknown): Obj[] {
  const edges = obj(connection).edges;
  return Array.isArray(edges) ? edges.map((e) => obj(obj(e).node)) : [];
}

/** Wave Money objects: { value, currency { code } }. */
function money(v: unknown): unknown {
  if (v === undefined || v === null) return v;
  const m = obj(v);
  const code = obj(m.currency).code;
  return code !== undefined ? { value: m.value, currency: code } : { value: m.value };
}

const pageFields = {
  page: z.number().int().min(1).optional().describe("Page number, starting at 1."),
  page_size: z.number().int().min(1).max(100).optional().describe("Records per page (default 20, max 100)."),
};

const waveId = (label: string) =>
  z.string().regex(/^[A-Za-z0-9_:.=+/-]{1,200}$/, `${label} is not a valid Wave ID.`).describe(label);

const dateField = (label: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be YYYY-MM-DD.`).describe(label);

const PAGE_INFO = "pageInfo { currentPage totalPages totalCount }";

// ---------- Businesses ----------

const LIST_BUSINESSES = `
query ListBusinesses($page: Int!, $pageSize: Int!) {
  businesses(page: $page, pageSize: $pageSize) {
    ${PAGE_INFO}
    edges { node { id name isPersonal isArchived currency { code } } }
  }
}`;

server.registerTool(
  "list_businesses",
  {
    title: "List businesses",
    description: "List the Wave businesses this token can access (read-only). Use the business ID to set WAVE_BUSINESS_ID.",
    inputSchema: { ...pageFields },
    annotations: READ_ONLY,
  },
  async ({ page, page_size }): Promise<ToolResult> => {
    try {
      const data = await client.query(LIST_BUSINESSES, { page: page ?? 1, pageSize: page_size ?? 20 });
      const conn = obj(data.businesses);
      return ok({
        businesses: nodes(conn).map((b) => ({ ...pick(b, ["id", "name", "isPersonal", "isArchived"]), currency: obj(b.currency).code })),
        page_info: conn.pageInfo,
        configured_business_id: client.businessId,
      });
    } catch (err) {
      return fail(err);
    }
  },
);

// ---------- Invoices ----------

const INVOICE_LIST_FIELDS_GQL = `
  id status invoiceNumber invoiceDate dueDate poNumber
  customer { id name }
  currency { code }
  total { value currency { code } }
  amountDue { value currency { code } }
  amountPaid { value currency { code } }
`;

const LIST_INVOICES = `
query ListInvoices(
  $businessId: ID!, $page: Int!, $pageSize: Int!, $status: InvoiceStatus, $customerId: ID,
  $start: Date, $end: Date, $invoiceNumber: String
) {
  business(id: $businessId) {
    id
    invoices(
      page: $page, pageSize: $pageSize, status: $status, customerId: $customerId,
      invoiceDateStart: $start, invoiceDateEnd: $end, invoiceNumber: $invoiceNumber
    ) {
      ${PAGE_INFO}
      edges { node { ${INVOICE_LIST_FIELDS_GQL} } }
    }
  }
}`;

function summariseInvoice(inv: Obj): Obj {
  return {
    ...pick(inv, ["id", "status", "invoiceNumber", "invoiceDate", "dueDate", "poNumber"]),
    customer: inv.customer ? pick(obj(inv.customer), ["id", "name"]) : undefined,
    currency: obj(inv.currency).code,
    total: money(inv.total),
    amountDue: money(inv.amountDue),
    amountPaid: money(inv.amountPaid),
  };
}

const INVOICE_STATUSES = ["DRAFT", "SAVED", "SENT", "VIEWED", "PARTIAL", "PAID", "OVERDUE", "OVERPAID", "UNPAID"] as const;

server.registerTool(
  "list_invoices",
  {
    title: "List invoices",
    description:
      "List invoices in the configured Wave business (read-only). Filter by status, customer, invoice date range or invoice number.",
    inputSchema: {
      status: z.enum(INVOICE_STATUSES).optional().describe("Filter by invoice status."),
      customer_id: waveId("Wave customer ID").optional(),
      invoice_date_start: dateField("Start date").optional(),
      invoice_date_end: dateField("End date").optional(),
      invoice_number: z.string().max(50).optional().describe("Find invoices whose number contains this text."),
      ...pageFields,
    },
    annotations: READ_ONLY,
  },
  async ({ status, customer_id, invoice_date_start, invoice_date_end, invoice_number, page, page_size }): Promise<ToolResult> => {
    try {
      const data = await client.query(LIST_INVOICES, {
        businessId: client.businessId,
        page: page ?? 1,
        pageSize: page_size ?? 20,
        status: status ?? null,
        customerId: customer_id ?? null,
        start: invoice_date_start ?? null,
        end: invoice_date_end ?? null,
        invoiceNumber: invoice_number ?? null,
      });
      const business = obj(data.business);
      if (!data.business) throw new WaveApiError("Wave business not found. Check WAVE_BUSINESS_ID.");
      const conn = obj(business.invoices);
      return ok({ invoices: nodes(conn).map(summariseInvoice), page_info: conn.pageInfo });
    } catch (err) {
      return fail(err);
    }
  },
);

const GET_INVOICE = `
query GetInvoice($businessId: ID!, $invoiceId: ID!) {
  business(id: $businessId) {
    id
    invoice(id: $invoiceId) {
      ${INVOICE_LIST_FIELDS_GQL}
      title subhead memo footer createdAt modifiedAt lastSentAt viewUrl pdfUrl
      discountTotal { value currency { code } }
      taxTotal { value currency { code } }
      items {
        product { id name }
        description quantity unitPrice
        subtotal { value currency { code } }
        total { value currency { code } }
        account { id name }
      }
    }
  }
}`;

server.registerTool(
  "get_invoice",
  {
    title: "Get invoice",
    description: "Get one invoice with its line items from the configured Wave business by invoice ID (read-only).",
    inputSchema: { invoice_id: waveId("Wave invoice ID") },
    annotations: READ_ONLY,
  },
  async ({ invoice_id }): Promise<ToolResult> => {
    try {
      const data = await client.query(GET_INVOICE, { businessId: client.businessId, invoiceId: invoice_id });
      const inv = obj(obj(data.business).invoice);
      if (!obj(data.business).invoice) throw new WaveApiError("Invoice not found in this Wave business.");
      const items = Array.isArray(inv.items) ? (inv.items as Obj[]) : [];
      return ok({
        ...summariseInvoice(inv),
        ...pick(inv, ["title", "subhead", "memo", "footer", "createdAt", "modifiedAt", "lastSentAt", "viewUrl", "pdfUrl"]),
        discountTotal: money(inv.discountTotal),
        taxTotal: money(inv.taxTotal),
        items: items.map((it) => ({
          product: it.product ? pick(obj(it.product), ["id", "name"]) : undefined,
          ...pick(it, ["description", "quantity", "unitPrice"]),
          subtotal: money(it.subtotal),
          total: money(it.total),
          account: it.account ? pick(obj(it.account), ["id", "name"]) : undefined,
        })),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

// ---------- Customers ----------

const LIST_CUSTOMERS = `
query ListCustomers($businessId: ID!, $page: Int!, $pageSize: Int!, $email: String) {
  business(id: $businessId) {
    id
    customers(page: $page, pageSize: $pageSize, sort: [NAME_ASC], email: $email) {
      ${PAGE_INFO}
      edges {
        node {
          id name firstName lastName email phone mobile displayId isArchived
          currency { code }
          outstandingAmount { value currency { code } }
          overdueAmount { value currency { code } }
        }
      }
    }
  }
}`;

server.registerTool(
  "list_customers",
  {
    title: "List customers",
    description: "List customers in the configured Wave business, sorted by name (read-only). Optionally filter by email.",
    inputSchema: {
      email: z.string().max(200).optional().describe("Find customers matching an email address."),
      ...pageFields,
    },
    annotations: READ_ONLY,
  },
  async ({ email, page, page_size }): Promise<ToolResult> => {
    try {
      const data = await client.query(LIST_CUSTOMERS, {
        businessId: client.businessId, page: page ?? 1, pageSize: page_size ?? 20, email: email ?? null,
      });
      if (!data.business) throw new WaveApiError("Wave business not found. Check WAVE_BUSINESS_ID.");
      const conn = obj(obj(data.business).customers);
      return ok({
        customers: nodes(conn).map((c) => ({
          ...pick(c, ["id", "name", "firstName", "lastName", "email", "phone", "mobile", "displayId", "isArchived"]),
          currency: obj(c.currency).code,
          outstandingAmount: money(c.outstandingAmount),
          overdueAmount: money(c.overdueAmount),
        })),
        page_info: conn.pageInfo,
      });
    } catch (err) {
      return fail(err);
    }
  },
);

// ---------- Accounts ----------

const ACCOUNT_TYPES = ["ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"] as const;

const LIST_ACCOUNTS = `
query ListAccounts($businessId: ID!, $page: Int!, $pageSize: Int!, $types: [AccountTypeValue!]) {
  business(id: $businessId) {
    id
    accounts(page: $page, pageSize: $pageSize, types: $types) {
      ${PAGE_INFO}
      edges {
        node {
          id name description displayId normalBalanceType isArchived
          type { name value }
          subtype { name value }
        }
      }
    }
  }
}`;

server.registerTool(
  "list_accounts",
  {
    title: "List accounts",
    description: "List the chart of accounts in the configured Wave business (read-only). Optionally filter by account type.",
    inputSchema: {
      types: z.array(z.enum(ACCOUNT_TYPES)).min(1).max(5).optional().describe("Filter by account types, for example [\"INCOME\"]."),
      ...pageFields,
    },
    annotations: READ_ONLY,
  },
  async ({ types, page, page_size }): Promise<ToolResult> => {
    try {
      const data = await client.query(LIST_ACCOUNTS, {
        businessId: client.businessId, page: page ?? 1, pageSize: page_size ?? 50, types: types ?? null,
      });
      if (!data.business) throw new WaveApiError("Wave business not found. Check WAVE_BUSINESS_ID.");
      const conn = obj(obj(data.business).accounts);
      return ok({
        accounts: nodes(conn).map((a) => ({
          ...pick(a, ["id", "name", "description", "displayId", "normalBalanceType", "isArchived"]),
          type: obj(a.type).value,
          subtype: obj(a.subtype).name,
        })),
        page_info: conn.pageInfo,
      });
    } catch (err) {
      return fail(err);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[wave-mcp-readonly] v${VERSION} ready (read-only).`);
