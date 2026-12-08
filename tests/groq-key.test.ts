import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGroqKey } from "../src/podcast/groq.js";
import { maskKey } from "../src/podcast/studio-routes.js";

const reply = (status: number) => (async () => new Response("{}", { status })) as typeof fetch;

test("checkGroqKey tells a working key from a refused one and from no answer", async () => {
  let sent: Headers | undefined;
  const spy = (async (_url: string, init?: RequestInit) => {
    sent = new Headers(init?.headers);
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  assert.equal(await checkGroqKey("gsk_test", spy), "ok");
  assert.equal(sent?.get("authorization"), "Bearer gsk_test");

  assert.equal(await checkGroqKey("gsk_bad", reply(401)), "refused");
  assert.equal(await checkGroqKey("gsk_bad", reply(403)), "refused");
  assert.equal(await checkGroqKey("gsk_test", reply(503)), "unreachable");
  const offline = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  assert.equal(await checkGroqKey("gsk_test", offline), "unreachable");
});

test("maskKey shows only the start and end of a key", () => {
  assert.equal(maskKey("gsk_abcdefghijklmnop1a2b"), "gsk_…1a2b");
  assert.equal(maskKey("  "), null);
  assert.equal(maskKey(undefined), null);
  assert.equal(maskKey("short12"), "…12");
});
