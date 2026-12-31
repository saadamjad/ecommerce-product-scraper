import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { JobRunner } from "../src/jobs.ts";
import { createApp } from "../src/server.ts";
import { fakeStore, photo, tempDir, unzip } from "./helpers.ts";

async function startApp(t: TestContext) {
  const settings = { outputDir: await tempDir(t), delayMs: 0, imageDelayMs: 0 };
  const jobs = new JobRunner(settings);
  const server = createApp(jobs, settings);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await jobs.stop();
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown, headers = {}) => {
    const res = await fetch(origin + path, {
      method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() as any };
  };
  return { origin, post, jobs };
}

test("check, export and download through the app", async (t) => {
  const image = await photo();
  const store = await fakeStore(t, (o) => ({
    "/wp-json/wc/store/v1/products?per_page=100&page=1": JSON.stringify([{
      id: 1, name: "Hat", permalink: `${o}/hat`, prices: { price: "500", currency_code: "USD" }, images: [{ src: `${o}/a.webp` }],
    }]),
    "/a.webp": image,
  }));
  const { origin, post, jobs } = await startApp(t);
  const url = store.url.href;

  const check = await post("/api/check", { url });
  assert.deepEqual(check.data.samples, [{ title: "Hat", price: 5, currency: "USD", image: `${url}a.webp` }]);

  assert.equal((await post("/api/start", { url, limit: null })).data.phase, "running");
  assert.deepEqual(await post("/api/start", { url, limit: null }), { status: 409, data: { code: "busy" } });
  while (jobs.running) await new Promise((resolve) => setTimeout(resolve, 10));

  const status = await (await fetch(`${origin}/api/status`)).json() as any;
  assert.equal(status.phase, "done");
  assert.equal(status.result.products, 1);
  assert.equal(status.result.path, undefined);
  assert.equal((await fetch(`${origin}/api/photos/${status.photos[0]}`)).headers.get("content-type"), "image/jpeg");
  const zip = await fetch(`${origin}/api/download`);
  assert.ok((await unzip(Buffer.from(await zip.arrayBuffer()))).has("images-01/hat-1.webp"));
  assert.equal((await post("/api/reset", {})).data.phase, "idle");
  assert.equal((await fetch(`${origin}/api/download`)).status, 404);
});

test("rejects bad links, other websites and other host names", async (t) => {
  const { origin, post } = await startApp(t);
  assert.deepEqual(await post("/api/check", { url: "jackets" }), { status: 400, data: { code: "invalid-link" } });
  assert.equal((await post("/api/start", { url: "a.test", limit: -1 })).status, 400);
  assert.equal((await post("/api/stop", {}, { origin: "https://evil.test" })).status, 403);
  assert.equal((await fetch(`${origin}/api/stop`, { method: "POST", body: "{}" })).status, 415);
  const status = await new Promise((resolve) =>
    request(`${origin}/api/status`, { headers: { host: "evil.test" } }, (res) => resolve(res.statusCode)).end());
  assert.equal(status, 403);
  assert.equal((await fetch(`${origin}/../package.json`)).status, 404);
});
