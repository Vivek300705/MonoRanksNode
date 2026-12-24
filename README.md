# MonoRanks for Node (unofficial sample)

A typed Node client for the [MonoRanks](https://monoranks.com/docs/api) API. One file, no dependencies, Node 18 or later. Every endpoint is typed from MonoRanks' OpenAPI description. Built from the public docs by Vivek Kumar Sulaniya. Not affiliated with MonoRanks.

```
npm install github:Vivek300705/MonoRanksNode
```

```js
import { MonoRanks } from "monoranks-node";

const mono = new MonoRanks({ apiKey: process.env.MONORANKS_API_KEY });

const { sites } = await mono.get("/sites");
console.log(sites);

for await (const row of mono.rows("/sites/{siteId}/search/rows", {
  params: { siteId: "your-site-id" },
  query: { from: "2026-09-01", to: "2026-09-30", dimension: "query" },
})) {
  console.log(row);
}

const audit = await mono.audit("your-site-id", { pageBudget: 100 });
console.log(audit.pagesChecked);
```

## What it handles for you

- **Pages.** `rows()` follows `nextCursor` until there is nothing left.
- **Audits.** `audit()` starts one and waits until it is done. A failed or cancelled audit throws.
- **The hourly limit.** A short `Retry-After` is waited for. One over a minute is thrown with `retryAfter`, instead of blocking your process.
- **Careful retries.** After a lost answer or a 5xx, only reads are sent again, so a lost answer never uses up a second audit start.

A refusal throws a `MonoRanksError` with `status`, `code`, `body` and `retryAfter`.

## Webhooks

```js
import { verifyWebhook } from "monoranks-node";

app.post("/monoranks", express.raw({ type: "application/json" }), (req, res) => {
  const event = verifyWebhook(req.body, req.headers, process.env.MONORANKS_WEBHOOK_SECRET);
  res.sendStatus(200);
});
```

It throws when the signature is wrong. Events can arrive twice, so skip an `event.id` you have seen.

## Tests

`npm test` runs against a local stand-in server, so it needs no key. It has not been run against a real MonoRanks account yet. `npm run types` rebuilds `api.d.ts` when the API description changes. That file is MonoRanks's own description in TypeScript form.
