/**
 * Minimal read-only client for the Wave GraphQL API (https://gql.waveapps.com/graphql/public).
 *
 * GraphQL sends every operation over HTTP POST, including reads. To stay read-only, this client only
 * ever sends documents that it defines itself, and assertReadOnlyQuery() refuses any document that is
 * not a single "query" operation. Mutations and subscriptions are never sent.
 * Credentials come only from environment variables; nothing is hardcoded.
 */

const DEFAULT_API_URL = "https://gql.waveapps.com/graphql/public";

export class WaveApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "WaveApiError";
  }
}

export interface WaveConfig {
  accessToken: string;
  businessId: string;
  apiUrl: string;
}

// HTTPS is required, except plain HTTP to the local machine (used only by the test suite's mock server).
const okUrl = (u: string) => u.startsWith("https://") || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(u);

const ID_PATTERN = /^[A-Za-z0-9_:.=+/-]{1,200}$/;

/** Reads configuration from environment variables and validates it. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): WaveConfig {
  const accessToken = (env.WAVE_ACCESS_TOKEN ?? "").trim();
  if (!accessToken) throw new Error("WAVE_ACCESS_TOKEN is required.");

  const businessId = (env.WAVE_BUSINESS_ID ?? "").trim();
  if (!ID_PATTERN.test(businessId)) {
    throw new Error("WAVE_BUSINESS_ID is required (run list_businesses to find it).");
  }

  const apiUrl = (env.WAVE_API_URL ?? DEFAULT_API_URL).trim();
  if (!okUrl(apiUrl)) throw new Error("WAVE_API_URL must be an https:// URL.");

  return { accessToken, businessId, apiUrl };
}

/** Removes comments and string literals so keywords inside them are not mistaken for operations. */
function stripCommentsAndStrings(doc: string): string {
  return doc
    .replace(/#[^\n\r]*/g, " ")
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""');
}

/**
 * Throws unless the document is exactly one GraphQL "query" operation.
 * Rejects mutations, subscriptions and multiple operations.
 */
export function assertReadOnlyQuery(doc: string): void {
  const clean = stripCommentsAndStrings(doc).trim();
  if (/\b(mutation|subscription)\b/.test(clean)) {
    throw new WaveApiError("Refused: only read-only GraphQL queries are allowed.");
  }
  const isShorthand = clean.startsWith("{");
  const isNamedQuery = /^query\b/.test(clean);
  if (!isShorthand && !isNamedQuery) {
    throw new WaveApiError("Refused: only read-only GraphQL queries are allowed.");
  }
  // Count top-level operation definitions: a second top-level "{" after the first operation closes.
  let depth = 0;
  let operations = 0;
  for (const ch of clean) {
    if (ch === "{") {
      if (depth === 0) operations++;
      depth++;
    } else if (ch === "}") {
      depth--;
    }
  }
  if (operations !== 1 || depth !== 0) {
    throw new WaveApiError("Refused: exactly one read-only GraphQL query is allowed per request.");
  }
}

export class WaveClient {
  constructor(private readonly cfg: WaveConfig) {}

  get businessId(): string {
    return this.cfg.businessId;
  }

  /** Sends one read-only GraphQL query. */
  async query(document: string, variables: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    assertReadOnlyQuery(document);

    const res = await fetch(this.cfg.apiUrl, {
      method: "POST", // GraphQL transport; the body is always a query, checked above.
      headers: {
        Authorization: `Bearer ${this.cfg.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query: document, variables }),
    });

    const body = (await res.json().catch(() => ({}))) as {
      data?: Record<string, unknown> | null;
      errors?: { message?: string; extensions?: { code?: string } }[];
    };

    if (!res.ok) {
      let hint = "";
      if (res.status === 401) hint = " Check WAVE_ACCESS_TOKEN; it may be invalid or revoked.";
      if (res.status === 429) hint = " Wave rate limit reached. Wait a moment and try again.";
      const detail = body.errors?.map((e) => e.message).filter(Boolean).join("; ") || res.statusText;
      throw new WaveApiError(`Wave request failed (${res.status}): ${detail}.${hint}`, res.status);
    }
    if (body.errors && body.errors.length > 0) {
      const detail = body.errors.map((e) => e.message ?? "unknown error").join("; ");
      throw new WaveApiError(`Wave returned an error: ${detail}`);
    }
    return body.data ?? {};
  }
}
