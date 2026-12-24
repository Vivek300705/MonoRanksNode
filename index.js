import { createHmac, timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const MAX_WAIT_MS = 60_000;

export class MonoRanksError extends Error {
  constructor(message, { status, code, body, retryAfter, cause } = {}) {
    super(message, { cause });
    this.name = "MonoRanksError";
    this.status = status; // undefined when there was no answer
    this.code = code;
    this.body = body; // the whole error answer
    this.retryAfter = retryAfter; // seconds
  }
}

const segment = (name, value) => {
  const text = String(value ?? "");
  if (!text || text === "." || text === "..") throw new TypeError(`"${name}" is missing or not usable in a path`);
  return encodeURIComponent(text);
};

export class MonoRanks {
  #apiKey;
  #options;

  constructor({ apiKey, ...options } = {}) {
    if (!apiKey) throw new TypeError("MonoRanks needs an apiKey");
    this.#apiKey = apiKey;
    this.#options = { baseUrl: "https://app.monoranks.com/api/v1", timeout: 60_000, maxRetries: 3, ...options };
  }

  get(path, options) {
    return this.#json("GET", path, options);
  }
  post(path, options) {
    return this.#json("POST", path, options);
  }
  put(path, options) {
    return this.#json("PUT", path, options);
  }
  patch(path, options) {
    return this.#json("PATCH", path, options);
  }
  delete(path, options) {
    return this.#json("DELETE", path, options);
  }

  /** Every row of a paged report, one page at a time. */
  async *rows(path, { query, ...options } = {}) {
    let cursor = query?.cursor;
    do {
      const page = await this.#json("GET", path, { ...options, query: { ...query, cursor } });
      yield* page.rows;
      cursor = page.nextCursor;
    } while (cursor);
  }

  /** Starts an audit and waits for it. */
  async audit(siteId, { interval = 10_000, maxWait = 60 * 60_000, onStatus, ...body } = {}) {
    const { auditId } = await this.#json("POST", "/sites/{siteId}/audits", { params: { siteId }, body });
    const giveUp = Date.now() + maxWait;
    for (;;) {
      const audit = await this.#json("GET", "/sites/{siteId}/audits/{auditId}", { params: { siteId, auditId } });
      onStatus?.(audit);
      if (audit.status === "done") return audit;
      if (audit.status === "failed" || audit.status === "cancelled") {
        throw new MonoRanksError(`Audit ${auditId} ${audit.status}`, { code: "audit_" + audit.status, body: audit });
      }
      if (Date.now() + interval > giveUp) throw new MonoRanksError(`Audit ${auditId} is still going`, { code: "still_running", body: audit });
      await sleep(interval);
    }
  }

  async #json(method, path, options) {
    const response = await this.#request(method, path, options);
    const text = await response.text();
    try {
      return text ? JSON.parse(text) : undefined;
    } catch (cause) {
      throw new MonoRanksError("MonoRanks answered with something that is not JSON", { status: response.status, code: "not_json", body: text, cause });
    }
  }

  async #request(method, path, { params, query = {}, body } = {}) {
    const url = new URL(this.#options.baseUrl + path.replace(/\{(\w+)\}/g, (_, name) => segment(name, params?.[name])));
    for (const [name, value] of Object.entries(query)) if (value != null) url.searchParams.set(name, value);
    const headers = { authorization: `Bearer ${this.#apiKey}`, accept: "application/json" };
    if (body !== undefined && !(body instanceof FormData)) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(body);
    }
    const repeatable = method === "GET";

    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#once(url, { method, headers, body });
      } catch (error) {
        const { status } = error;
        // A 429 was turned away before anything happened. After a lost answer or a 5xx, only a GET is safe to send again.
        const retryable = status === 429 || (repeatable && (!status || status >= 500));
        const backoff = Math.min(30_000, 500 * 2 ** attempt) * (0.5 + Math.random() / 2);
        const wait = Math.max(backoff, (error.retryAfter ?? 0) * 1000);
        if (!retryable || attempt >= this.#options.maxRetries || wait > MAX_WAIT_MS) throw error;
        await sleep(wait);
      }
    }
  }

  async #once(url, init) {
    let response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(this.#options.timeout) });
      // Read here, so an answer that breaks off counts as lost.
      const content = await response.arrayBuffer();
      response = new Response(content.byteLength ? content : null, response);
    } catch (cause) {
      throw new MonoRanksError(`No answer from MonoRanks: ${cause.message}`, { code: "no_answer", cause });
    }
    if (response.ok) return response;
    const body = await response.json().catch(() => undefined);
    const { message, code } = body?.error ?? {};
    throw new MonoRanksError(message ?? `MonoRanks answered ${response.status}`, {
      status: response.status,
      code,
      body,
      retryAfter: Number(response.headers.get("retry-after")) || undefined,
    });
  }
}

/** Checks a webhook and returns its event. Throws when it is not from MonoRanks. rawBody must be the body exactly as received. */
export function verifyWebhook(rawBody, headers, secret) {
  const header = (typeof headers.get === "function" ? headers.get("x-monoranks-signature") : headers["x-monoranks-signature"]) ?? "";
  const given = Buffer.from(header);
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex"));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new MonoRanksError("Not a valid MonoRanks webhook", { code: "invalid_signature" });
  }
  return JSON.parse(Buffer.from(rawBody).toString());
}
