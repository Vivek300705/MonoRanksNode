import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { MonoRanks, MonoRanksError, verifyWebhook } from "./index.js";

let calls, answers, server, client;
before(async () => {
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
    const next = answers.shift() ?? [200, { ok: true }];
    if (next === "lost") return req.socket.destroy();
    const [status, answer, headers] = next;
    res.writeHead(status, headers).end(typeof answer === "object" ? JSON.stringify(answer) : answer);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  client = new MonoRanks({ apiKey: "mr_ws_test", baseUrl: `http://127.0.0.1:${server.address().port}/api/v1`, timeout: 2000 });
});
after(() => server.close());
beforeEach(() => {
  calls = [];
  answers = [];
});

const params = { siteId: "s1" };

test("rows() walks every page and keeps the filters", async () => {
  answers = [[200, { rows: [{ query: "a" }], nextCursor: "c/2" }], [200, { rows: [{ query: "b" }], nextCursor: null }]];
  const found = [];
  for await (const row of client.rows("/sites/{siteId}/search/rows", { params, query: { from: "2026-09-01", to: "2026-09-30" } })) found.push(row.query);
  assert.deepEqual(found, ["a", "b"]);
  assert.deepEqual(calls.map((c) => c.url), [
    "/api/v1/sites/s1/search/rows?from=2026-09-01&to=2026-09-30",
    "/api/v1/sites/s1/search/rows?from=2026-09-01&to=2026-09-30&cursor=c%2F2",
  ]);
  assert.equal(calls[0].headers.authorization, "Bearer mr_ws_test");
});

test("audit() starts one audit and waits until it is done", async () => {
  answers = [[202, { queued: true, auditId: "a1", status: "queued" }], [200, { id: "a1", status: "running" }], [200, { id: "a1", status: "done", pagesChecked: 50 }]];
  const audit = await client.audit("s1", { pageBudget: 50, interval: 1 });
  assert.equal(audit.pagesChecked, 50);
  assert.deepEqual(JSON.parse(calls[0].body), { pageBudget: 50 });
  assert.equal(calls.length, 3);
});

test("a failed audit throws, and so does one that takes too long", async () => {
  answers = [[202, { auditId: "a1" }], [200, { status: "failed" }]];
  await assert.rejects(client.audit("s1"), (e) => e instanceof MonoRanksError && e.code === "audit_failed");
  answers = [[202, { auditId: "a1" }], [200, { status: "running" }]];
  await assert.rejects(client.audit("s1", { interval: 50, maxWait: 10 }), { code: "still_running" });
});

test("a GET is retried after a 5xx, and errors keep their code", async () => {
  answers = [[503, {}], [200, { sites: [] }]];
  assert.deepEqual(await client.get("/sites"), { sites: [] });
  answers = [[400, { error: { code: "not_stored", message: "Not stored" } }]];
  await assert.rejects(client.get("/sites"), { status: 400, code: "not_stored", message: "Not stored" });
});

test("a lost answer to a POST is not sent again", async () => {
  answers = ["lost"];
  await assert.rejects(client.post("/sites/{siteId}/audits", { params }), { code: "no_answer" });
  assert.equal(calls.length, 1);
});

test("a long Retry-After is thrown, not waited for", async () => {
  answers = [[429, {}, { "retry-after": "1800" }]];
  await assert.rejects(client.get("/sites"), { status: 429, retryAfter: 1800 });
  assert.equal(calls.length, 1);
});

test("verifyWebhook accepts a genuine event and refuses a changed one", () => {
  const body = JSON.stringify({ id: "e1", event: "score.changed" });
  const headers = { "x-monoranks-signature": "sha256=" + createHmac("sha256", "whsec").update(body).digest("hex") };
  assert.deepEqual(verifyWebhook(Buffer.from(body), headers, "whsec"), JSON.parse(body));
  assert.deepEqual(verifyWebhook(body, new Headers(headers), "whsec"), JSON.parse(body));
  for (const bad of [
    () => verifyWebhook(body + " ", headers, "whsec"),
    () => verifyWebhook(body, headers, "other"),
    () => verifyWebhook(body, {}, "whsec"),
  ]) assert.throws(bad, { code: "invalid_signature" });
});
