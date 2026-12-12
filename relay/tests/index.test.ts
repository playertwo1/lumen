import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, before, describe, it } from "node:test";
import worker from "../src/index.ts";
import type { Env } from "../src/index.ts";

const VALID_KEY = "abcdefghijklmnopqrstuvwxyz0123456789_-ABCDEF";
const VALID_PAYLOAD = {
  token: "0123456789abcdef0123456789abcdef",
  env: "development" as const,
  event: "start" as const,
  state: {
    pillId: "p1",
    agent: "test-marker",
    color: "blue",
    state: "idle",
    statusText: "ping",
    tone: "neutral",
    stepIndex: 0,
    stepCount: 1,
    others: 0,
  },
};

let testPem = "";
const originalFetch = globalThis.fetch;

async function generateTestPem(): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const b64 =
    Buffer.from(pkcs8)
      .toString("base64")
      .match(/.{1,64}/g)
      ?.join("\n") ?? "";
  return [
    "-----BEGIN",
    " PRIVATE KEY-----\n",
    b64,
    "\n-----END",
    " PRIVATE KEY-----",
  ].join("");
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APNS_KEY: testPem,
    APNS_KEY_ID: "TESTKEY123",
    APNS_TEAM_ID: "TESTTEAM99",
    APNS_TOPIC: "com.example.test",
    ACCESS_KEY: VALID_KEY,
    ...overrides,
  };
}

function makeRequest(
  body: unknown = VALID_PAYLOAD,
  headers: Record<string, string> = {},
  path = "/v1/live-activity",
  method = "POST",
): Request {
  const init: RequestInit = {
    method,
    headers: { "content-type": "application/json", ...headers },
  };
  if (method !== "GET" && method !== "HEAD" && body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request(`https://coucou-relay.local${path}`, init);
}

describe("APNs relay worker", () => {
  before(async () => {
    testPem = await generateTestPem();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("answers health check GET / with 200 without auth or rate limit", async () => {
    let limitCalled = false;
    const res = await worker.fetch(
      new Request("https://coucou-relay.local/", { method: "GET" }),
      makeEnv({
        ACCESS_KEY: undefined,
        PUSH_LIMIT: {
          async limit() {
            limitCalled = true;
            return { success: false };
          },
        },
      }),
    );
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "Coucou relay");
    assert.equal(limitCalled, false);
  });

  it("returns 404 for unknown routes or wrong methods", async () => {
    const res = await worker.fetch(
      makeRequest(undefined, {}, "/v1/live-activity", "GET"),
      makeEnv(),
    );
    assert.equal(res.status, 404);
  });

  it("fails closed with 401 and zero outbound fetch calls when ACCESS_KEY is unset", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const req = new Request("https://coucou-relay.local/v1/live-activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(VALID_PAYLOAD),
    });
    const res = await worker.fetch(req, {
      APNS_KEY: testPem,
      APNS_KEY_ID: "TESTKEY123",
      APNS_TEAM_ID: "TESTTEAM99",
      APNS_TOPIC: "com.example.test",
    });

    assert.equal(res.status, 401);
    assert.equal(fetchCalls, 0);
  });

  it("returns 401 with zero outbound fetch calls when Authorization is missing, wrong, malformed, or ACCESS_KEY is too short", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const cases: Array<{
      name: string;
      env: Env;
      headers: Record<string, string>;
    }> = [
      { name: "missing Authorization header", env: makeEnv(), headers: {} },
      {
        name: "wrong bearer token",
        env: makeEnv(),
        headers: {
          Authorization: ["Bear", "er wrong_token_value_123456"].join(""),
        },
      },
      {
        name: "non-Bearer scheme",
        env: makeEnv(),
        headers: { Authorization: `Basic ${VALID_KEY}` },
      },
      {
        name: "short ACCESS_KEY (< 16 chars)",
        env: makeEnv({ ACCESS_KEY: "short-key" }),
        headers: { Authorization: "Bearer short-key" },
      },
      {
        name: "unset ACCESS_KEY even with Bearer header",
        env: makeEnv({ ACCESS_KEY: undefined }),
        headers: { Authorization: `Bearer ${VALID_KEY}` },
      },
    ];

    for (const tc of cases) {
      const res = await worker.fetch(
        makeRequest(VALID_PAYLOAD, tc.headers),
        tc.env,
      );
      assert.equal(res.status, 401, `expected 401 for ${tc.name}`);
    }
    assert.equal(fetchCalls, 0);
  });

  it("returns 429 with zero outbound fetch calls when PUSH_LIMIT rejects", async () => {
    let fetchCalls = 0;
    const seenKeys: string[] = [];
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const res = await worker.fetch(
      makeRequest(VALID_PAYLOAD, {
        Authorization: `Bearer ${VALID_KEY}`,
        "CF-Connecting-IP": "203.0.113.42",
      }),
      makeEnv({
        PUSH_LIMIT: {
          async limit({ key }) {
            seenKeys.push(key);
            return { success: false };
          },
        },
      }),
    );

    assert.equal(res.status, 429);
    assert.deepEqual(seenKeys, ["203.0.113.42"]);
    assert.equal(fetchCalls, 0);
  });

  it("falls back to 'unknown' rate-limit key when CF-Connecting-IP is absent", async () => {
    const seenKeys: string[] = [];
    const res = await worker.fetch(
      makeRequest(VALID_PAYLOAD, { Authorization: `Bearer ${VALID_KEY}` }),
      makeEnv({
        PUSH_LIMIT: {
          async limit({ key }) {
            seenKeys.push(key);
            return { success: false };
          },
        },
      }),
    );

    assert.equal(res.status, 429);
    assert.deepEqual(seenKeys, ["unknown"]);
  });

  it("forwards to APNs and returns 200 with a valid bearer token (with or without PUSH_LIMIT)", async () => {
    let fetchCalls = 0;
    let forwardedUrl = "";
    let apnsAuth = "";
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      fetchCalls += 1;
      forwardedUrl = String(input);
      const headers = new Headers(init?.headers);
      apnsAuth = headers.get("authorization") ?? "";
      return new Response("", { status: 200 });
    }) as typeof fetch;

    const res = await worker.fetch(
      makeRequest(VALID_PAYLOAD, { Authorization: `Bearer ${VALID_KEY}` }),
      makeEnv({
        PUSH_LIMIT: {
          async limit() {
            return { success: true };
          },
        },
      }),
    );

    assert.equal(res.status, 200);
    assert.equal(await res.text(), "ok");
    assert.equal(fetchCalls, 1);
    assert.equal(
      forwardedUrl,
      `https://api.sandbox.push.apple.com/3/device/${VALID_PAYLOAD.token}`,
    );
    assert.match(
      apnsAuth,
      /^bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
    );
  });

  it("preserves existing 400, 413, 410, 502, and 504 responses for authenticated requests", async () => {
    const authHeader = { Authorization: `Bearer ${VALID_KEY}` };

    const badJson = await worker.fetch(
      makeRequest("{not-json", authHeader),
      makeEnv(),
    );
    assert.equal(badJson.status, 400);

    const tooLarge = await worker.fetch(
      makeRequest("x".repeat(5000), authHeader),
      makeEnv(),
    );
    assert.equal(tooLarge.status, 413);

    globalThis.fetch = (async () =>
      new Response('{"reason":"Unregistered"}', {
        status: 410,
      })) as typeof fetch;
    const gone = await worker.fetch(
      makeRequest(VALID_PAYLOAD, authHeader),
      makeEnv(),
    );
    assert.equal(gone.status, 410);

    globalThis.fetch = (async () =>
      new Response('{"reason":"BadDeviceToken"}', {
        status: 400,
      })) as typeof fetch;
    const badGateway = await worker.fetch(
      makeRequest(VALID_PAYLOAD, authHeader),
      makeEnv(),
    );
    assert.equal(badGateway.status, 502);
    assert.equal(badGateway.headers.get("x-apns-status"), "400");

    globalThis.fetch = (async () => {
      throw new Error("timeout");
    }) as typeof fetch;
    const timeout = await worker.fetch(
      makeRequest(VALID_PAYLOAD, authHeader),
      makeEnv(),
    );
    assert.equal(timeout.status, 504);
  });

  it("configures PUSH_LIMIT in wrangler.toml without committing ACCESS_KEY", () => {
    const toml = readFileSync(
      new URL("../wrangler.toml", import.meta.url),
      "utf8",
    );
    assert.match(toml, /\[\[ratelimits\]\][\s\S]*name\s*=\s*"PUSH_LIMIT"/);
    assert.doesNotMatch(toml, /^\s*ACCESS_KEY\s*=/m);
  });
});
