import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGroqKey } from "../src/podcast/groq.js";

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
