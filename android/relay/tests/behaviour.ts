// One behaviour suite, run against the Worker (inside workerd, tests/worker.relay.test.ts) and against the Node twin
// (tests/node.relay.test.ts). The same expectations hold for both, so the twin that the Rust and Kotlin clients are tested
// against really behaves like the relay that is deployed.

import { describe, expect, it, afterAll, beforeAll } from "vitest";

export const ACCESS = "test-access-key-test-access-key-0123456789";
export const OTHER_ACCESS = "another-access-key-another-access-key-9876543210";

export type Msg =
  | { kind: "binary"; data: Uint8Array }
  | { kind: "text"; data: string }
  | { kind: "close"; code: number; reason: string };

export interface Conn {
  next(timeoutMs?: number): Promise<Msg>;
  /** Resolves true if nothing arrives within `ms`. */
  quiet(ms?: number): Promise<boolean>;
  send(data: Uint8Array | string): void;
  close(code?: number, reason?: string): void;
}

export interface Options {
  key?: string | null; // null: no Authorization header
  protocols?: string; // the whole Sec-WebSocket-Protocol offer
  proof?: string; // join proof only (builds the offer)
}

export interface HttpInit {
  headers?: Record<string, string>;
  body?: Uint8Array | string;
}

export interface Harness {
  http(
    path: string,
    method?: string,
    init?: HttpInit,
  ): Promise<{ status: number; text: string }>;
  connect(
    room: string,
    role: string,
    options?: Options,
  ): Promise<Conn | { refused: number }>;
  setAccessKey(key: string | undefined): Promise<void>;
  /** Rooms that exist (Node: with a live socket; Worker: objects ever created in this test file). */
  roomsCreated(): Promise<number>;
  stop(): Promise<void>;
}

export const randomRoom = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
export const proofOf = (seed: number) =>
  Buffer.from(new Uint8Array(32).fill(seed)).toString("base64url");
export const offer = (proof: string) => `coucou.v1, coucou.join.${proof}`;
const isConn = (c: Conn | { refused: number }): c is Conn => !("refused" in c);

export async function open(
  h: Harness,
  room: string,
  role: string,
  o: Options = {},
): Promise<Conn> {
  const c = await h.connect(room, role, o);
  if (!isConn(c)) throw new Error(`refused with ${c.refused}`);
  return c;
}

export function behaviour(name: string, make: () => Promise<Harness>) {
  describe(`${name}: the relay`, () => {
    let h: Harness;
    beforeAll(async () => {
      h = await make();
    });
    afterAll(async () => {
      await h.stop();
    });

    const P1 = proofOf(1);
    const pair = async (room = randomRoom(), proof = P1) => {
      const pc = await open(h, room, "pc", { proof });
      const phone = await open(h, room, "phone", { proof });
      expect(await pc.next()).toEqual({
        kind: "text",
        data: '{"peer":"online"}',
      });
      expect(await phone.next()).toEqual({
        kind: "text",
        data: '{"peer":"online"}',
      });
      return { room, pc, phone };
    };

    it("answers the health check and nothing else on /", async () => {
      expect(await h.http("/")).toEqual({
        status: 200,
        text: "Coucou link relay",
      });
      expect((await h.http("/", "POST")).status).toBe(405);
      expect((await h.http("/elsewhere")).status).toBe(404);
    });

    it("refuses a bad path, room id or role with 404 and creates no room", async () => {
      const before = await h.roomsCreated();
      const good = randomRoom();
      const bad = [
        ["short", "phone"],
        [good + "x", "phone"],
        [good.slice(0, 21) + "!", "phone"],
        [good, "tablet"],
        [good, ""],
      ] as const;
      for (const [room, role] of bad)
        expect(await h.connect(room, role, { proof: P1 })).toEqual({
          refused: 404,
        });
      expect(await h.roomsCreated()).toBe(before);
    });

    it("refuses a missing, wrong or malformed access key with 401, before any room exists", async () => {
      const before = await h.roomsCreated();
      const room = randomRoom();
      for (const key of [
        null,
        "",
        "short",
        OTHER_ACCESS,
        ACCESS + "x",
        ACCESS.slice(1),
        ACCESS.toUpperCase(),
      ]) {
        expect(
          await h.connect(room, "pc", { key, proof: P1 }),
          String(key),
        ).toEqual({ refused: 401 });
      }
      expect(await h.roomsCreated()).toBe(before);
    });

    it("refuses a missing or malformed join proof with 400", async () => {
      const room = randomRoom();
      for (const protocols of [
        "",
        "coucou.v1",
        "coucou.join." + proofOf(1),
        "coucou.v1, coucou.join.short",
        "coucou.v1, coucou.join." + proofOf(1) + "A",
        "coucou.v1, coucou.join." + proofOf(1) + ", coucou.join." + proofOf(2),
        "other, coucou.join." + proofOf(1),
      ]) {
        expect(await h.connect(room, "pc", { protocols }), protocols).toEqual({
          refused: 400,
        });
      }
    });

    it("fails closed: with no access key configured every room request is refused", async () => {
      await h.setAccessKey(undefined);
      try {
        expect(await h.connect(randomRoom(), "pc", { proof: P1 })).toEqual({
          refused: 401,
        });
        expect(
          await h.connect(randomRoom(), "pc", { key: "", proof: P1 }),
        ).toEqual({ refused: 401 });
        expect((await h.http("/")).status).toBe(200); // the health check needs no key
      } finally {
        await h.setAccessKey(ACCESS);
      }
    });

    it("forwards binary frames both ways, byte for byte, and tells each side the other arrived", async () => {
      const { pc, phone } = await pair();
      const all = Uint8Array.from({ length: 256 }, (_, i) => i);
      phone.send(all);
      expect(await pc.next()).toEqual({ kind: "binary", data: all });
      pc.send(new Uint8Array([9, 8, 7]));
      expect(await phone.next()).toEqual({
        kind: "binary",
        data: new Uint8Array([9, 8, 7]),
      });
      pc.send(new Uint8Array(0));
      expect(await phone.next()).toEqual({
        kind: "binary",
        data: new Uint8Array(0),
      });
      const biggest = new Uint8Array(66_000).fill(0xab);
      phone.send(biggest);
      const got = await pc.next(5000);
      expect(got.kind === "binary" && got.data.length).toBe(66_000);
    });

    it("forwards a burst in the order it was sent", async () => {
      const { pc, phone } = await pair();
      // Under the rate burst (60); frames of different sizes, as a conversation sends them.
      const count = 50;
      for (let i = 0; i < count; i++)
        phone.send(new Uint8Array(1 + ((i * 7919) % 40_000)).fill(i));
      const order: number[] = [];
      for (let i = 0; i < count; i++) {
        const m = await pc.next(5000);
        if (m.kind === "binary") order.push(m.data[0]);
      }
      expect(order).toEqual(Array.from({ length: count }, (_, i) => i));
    });

    it("closes a socket that sends a frame over 66,000 bytes (1009)", async () => {
      const { pc, phone } = await pair();
      phone.send(new Uint8Array(66_001));
      const m = await phone.next(5000);
      expect(m.kind === "close" && m.code).toBe(1009);
      // The other side only hears that the peer left.
      expect(await pc.next()).toEqual({
        kind: "text",
        data: '{"peer":"offline"}',
      });
    });

    it("never buffers: a frame for an absent peer is dropped and the sender hears 'offline'", async () => {
      const room = randomRoom();
      const phone = await open(h, room, "phone", { proof: P1 });
      phone.send(new Uint8Array([1, 2, 3]));
      expect(await phone.next()).toEqual({
        kind: "text",
        data: '{"peer":"offline"}',
      });
      const pc = await open(h, room, "pc", { proof: P1 });
      expect(await pc.next()).toEqual({
        kind: "text",
        data: '{"peer":"online"}',
      });
      expect(await phone.next()).toEqual({
        kind: "text",
        data: '{"peer":"online"}',
      });
      expect(await pc.quiet(300)).toBe(true); // the dropped frame did not come back
    });

    it("tells the remaining side when the other leaves", async () => {
      const { pc, phone } = await pair();
      pc.close(1000, "bye");
      expect(await phone.next()).toEqual({
        kind: "text",
        data: '{"peer":"offline"}',
      });
    });

    it("answers a text 'ping' with 'pong' and closes on any other text (1003)", async () => {
      const { pc, phone } = await pair();
      phone.send("ping");
      expect(await phone.next()).toEqual({ kind: "text", data: "pong" });
      expect(await pc.quiet(200)).toBe(true); // a heartbeat is not forwarded
      phone.send("hello there");
      const m = await phone.next();
      expect(m.kind === "close" && m.code).toBe(1003);
    });

    it("refuses a second key for a room that is held (1008) and leaves the first pair alone", async () => {
      const { room, pc, phone } = await pair();
      const intruder = await open(h, room, "pc", { proof: proofOf(2) });
      const m = await intruder.next();
      expect(m).toEqual({ kind: "close", code: 1008, reason: "join proof" });
      pc.send(new Uint8Array([5]));
      expect(await phone.next()).toEqual({
        kind: "binary",
        data: new Uint8Array([5]),
      });
    });

    it("lets a role's new socket replace the old one (1000 'replaced') without telling the other side it left", async () => {
      const { room, pc, phone } = await pair();
      const again = await open(h, room, "pc", { proof: P1 });
      expect(await pc.next()).toEqual({
        kind: "close",
        code: 1000,
        reason: "replaced",
      });
      expect(await again.next()).toEqual({
        kind: "text",
        data: '{"peer":"online"}',
      });
      expect(await phone.next()).toEqual({
        kind: "text",
        data: '{"peer":"online"}',
      });
      again.send(new Uint8Array([7]));
      expect(await phone.next()).toEqual({
        kind: "binary",
        data: new Uint8Array([7]),
      });
    });

    it("keeps rooms apart", async () => {
      const a = await pair();
      const b = await pair();
      a.pc.send(new Uint8Array([1]));
      expect(await a.phone.next()).toEqual({
        kind: "binary",
        data: new Uint8Array([1]),
      });
      expect(await b.phone.quiet(200)).toBe(true);
      expect(await b.pc.quiet(100)).toBe(true);
    });

    it("closes a socket that floods (1008 'rate')", async () => {
      const { pc, phone } = await pair();
      for (let i = 0; i < 300; i++) phone.send(new Uint8Array([i & 255]));
      let closed: Msg | undefined;
      for (let i = 0; i < 400 && !closed; i++) {
        const m = await phone.next(3000);
        if (m.kind === "close") closed = m;
      }
      expect(closed).toEqual({ kind: "close", code: 1008, reason: "rate" });
      // The other side received at most the burst and the refill, far fewer than 300.
      let got = 0;
      while (!(await pc.quiet(150))) {
        const m = await pc.next();
        if (m.kind === "binary") got++;
      }
      expect(got).toBeGreaterThan(30);
      expect(got).toBeLessThan(150);
    });

    it("closes live sockets at their next frame when the access key is rotated, and refuses the old key", async () => {
      const { room, pc, phone } = await pair();
      await h.setAccessKey(OTHER_ACCESS);
      try {
        phone.send(new Uint8Array([1]));
        const m = await phone.next();
        expect(m).toEqual({
          kind: "close",
          code: 1008,
          reason: "access key changed",
        });
        expect(
          await h.connect(room, "phone", { key: ACCESS, proof: P1 }),
        ).toEqual({ refused: 401 });
        const fresh = await open(h, room, "phone", {
          key: OTHER_ACCESS,
          proof: P1,
        });
        expect(fresh).toBeTruthy();
        void pc;
      } finally {
        await h.setAccessKey(ACCESS);
      }
    });

    describe("persistent mailbox (L6.1)", () => {
      const hdrs = (
        proof = P1,
        key: string | null = ACCESS,
        msgId?: string,
      ) => {
        const out: Record<string, string> = { "X-Lumen-Join": proof };
        if (key !== null) out.Authorization = `Bearer ${key}`;
        if (msgId) out["X-Lumen-Msg-Id"] = msgId;
        return out;
      };

      it("refuses unauthorized or malformed mailbox requests before reading any room", async () => {
        const room = randomRoom();
        expect(
          (
            await h.http(`/v1/mailbox/${room}/messages?to=phone`, "POST", {
              headers: {
                Authorization: `Bearer ${ACCESS}`,
                "X-Lumen-Join": P1,
              },
              body: new Uint8Array([1, 2]),
            })
          ).status,
        ).toBe(201);
        expect(
          (
            await h.http(`/v1/mailbox/bad/messages?for=phone`, "GET", {
              headers: hdrs(),
            })
          ).status,
        ).toBe(404);
        expect(
          (
            await h.http(`/v1/mailbox/${room}/messages?for=phone`, "DELETE", {
              headers: hdrs(),
            })
          ).status,
        ).toBe(405);
        expect(
          (
            await h.http(`/v1/mailbox/${room}/messages?for=phone`, "GET", {
              headers: hdrs(P1, null),
            })
          ).status,
        ).toBe(401);
        expect(
          (
            await h.http(`/v1/mailbox/${room}/messages?for=phone`, "GET", {
              headers: {
                Authorization: `Bearer ${ACCESS}`,
                "X-Lumen-Join": "short",
              },
            })
          ).status,
        ).toBe(400);
        expect(
          (
            await h.http(`/v1/mailbox/${room}/messages?for=phone`, "GET", {
              headers: hdrs(proofOf(9)),
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await h.http(`/v1/mailbox/${room}/messages?to=phone`, "POST", {
              headers: hdrs(),
              body: new Uint8Array(0),
            })
          ).status,
        ).toBe(400);
        expect(
          (
            await h.http(`/v1/mailbox/${room}/messages?to=phone`, "POST", {
              headers: hdrs(),
              body: new Uint8Array(66_001),
            })
          ).status,
        ).toBe(413);
      });

      it("stores opaque ciphertext while peer is offline, deduplicates msgId, delivers once, acks, and measures Free plan quota", async () => {
        const room = randomRoom();
        const cipher = new Uint8Array([1, 9, 8, 7, 6, 5, 4, 3]);
        const post1 = await h.http(
          `/v1/mailbox/${room}/messages?to=phone`,
          "POST",
          {
            headers: hdrs(P1, ACCESS, "mut-syn-l61-001"),
            body: cipher,
          },
        );
        expect(post1.status).toBe(201);
        const body1 = JSON.parse(post1.text);
        expect(body1.seq).toBe(1);
        expect(body1.duplicate).toBe(false);
        expect(body1.freePlan.dailyWriteLimit).toBe(100_000);
        expect(body1.freePlan.dailyWrites).toBeGreaterThan(0);
        expect(body1.freePlan.dailyWritePct).toBeLessThan(1);

        // Retry with the same X-Lumen-Msg-Id returns existing seq without duplicating storage.
        const postDup = await h.http(
          `/v1/mailbox/${room}/messages?to=phone`,
          "POST",
          {
            headers: hdrs(P1, ACCESS, "mut-syn-l61-001"),
            body: cipher,
          },
        );
        expect(postDup.status).toBe(200);
        expect(JSON.parse(postDup.text).duplicate).toBe(true);
        expect(JSON.parse(postDup.text).seq).toBe(1);

        const pull = await h.http(
          `/v1/mailbox/${room}/messages?for=phone&after=0`,
          "GET",
          { headers: hdrs() },
        );
        expect(pull.status).toBe(200);
        const pulled = JSON.parse(pull.text);
        expect(pulled.messages).toHaveLength(1);
        expect(pulled.messages[0].id).toBe("mut-syn-l61-001");
        expect(
          Uint8Array.from(Buffer.from(pulled.messages[0].payloadB64, "base64")),
        ).toEqual(cipher);

        const ack = await h.http(`/v1/mailbox/${room}/ack?for=phone`, "POST", {
          headers: hdrs(),
          body: JSON.stringify({ uptoSeq: pulled.latestSeq }),
        });
        expect(ack.status).toBe(200);
        expect(JSON.parse(ack.text).deleted).toBe(1);
        expect(JSON.parse(ack.text).remaining).toBe(0);

        const emptyPull = await h.http(
          `/v1/mailbox/${room}/messages?for=phone&after=0`,
          "GET",
          { headers: hdrs() },
        );
        expect(JSON.parse(emptyPull.text).messages).toEqual([]);
      });

      it("revokes a room permanently across mailbox and live room endpoints", async () => {
        const { room, phone } = await pair();
        await h.http(`/v1/mailbox/${room}/messages?to=phone`, "POST", {
          headers: hdrs(P1, ACCESS, "mut-syn-l61-rev"),
          body: new Uint8Array([10, 20, 30]),
        });
        const rev = await h.http(`/v1/mailbox/${room}/revoke`, "POST", {
          headers: hdrs(),
        });
        expect(rev.status).toBe(200);
        expect(JSON.parse(rev.text).revoked).toBe(true);

        const closeMsg = await phone.next();
        expect(closeMsg).toEqual({
          kind: "close",
          code: 1008,
          reason: "revoked",
        });
        expect(
          (
            await h.http(`/v1/mailbox/${room}/messages?for=phone`, "GET", {
              headers: hdrs(),
            })
          ).status,
        ).toBe(410);
        const wsAfter = await open(h, room, "phone", { proof: P1 });
        expect(await wsAfter.next()).toEqual({
          kind: "close",
          code: 1008,
          reason: "revoked",
        });
      });

      it("rejects mailbox HTTP requests with 403 when a live WebSocket holds a different join proof", async () => {
        const wrongProof = proofOf(2);

        // Scenario 1: revoke and all mailbox endpoints on a live room without mailbox_meta must return 403 and keep the live socket open.
        const roomRevoke = randomRoom();
        const pc1 = await open(h, roomRevoke, "pc", { proof: P1 });

        expect(
          (
            await h.http(`/v1/mailbox/${roomRevoke}/revoke`, "POST", {
              headers: hdrs(wrongProof),
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await h.http(
              `/v1/mailbox/${roomRevoke}/messages?to=phone`,
              "POST",
              {
                headers: hdrs(wrongProof),
                body: new Uint8Array([1, 2, 3]),
              },
            )
          ).status,
        ).toBe(403);
        expect(
          (
            await h.http(
              `/v1/mailbox/${roomRevoke}/messages?for=phone&after=0`,
              "GET",
              { headers: hdrs(wrongProof) },
            )
          ).status,
        ).toBe(403);
        expect(
          (
            await h.http(`/v1/mailbox/${roomRevoke}/ack?for=phone`, "POST", {
              headers: hdrs(wrongProof),
              body: JSON.stringify({ uptoSeq: 1 }),
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await h.http(`/v1/mailbox/${roomRevoke}/stats`, "GET", {
              headers: hdrs(wrongProof),
            })
          ).status,
        ).toBe(403);

        expect(await pc1.quiet(150)).toBe(true);

        // Scenario 2: mismatched POST /messages cannot pin a rogue join_verifier; legitimate peer with P1 still connects and uses the room.
        const roomHijack = randomRoom();
        const pc2 = await open(h, roomHijack, "pc", { proof: P1 });
        expect(
          (
            await h.http(
              `/v1/mailbox/${roomHijack}/messages?to=phone`,
              "POST",
              {
                headers: hdrs(wrongProof),
                body: new TextEncoder().encode("inert-marker"),
              },
            )
          ).status,
        ).toBe(403);
        expect(await pc2.quiet(150)).toBe(true);

        const phone2 = await open(h, roomHijack, "phone", { proof: P1 });
        expect(await pc2.next()).toEqual({
          kind: "text",
          data: '{"peer":"online"}',
        });
        expect(await phone2.next()).toEqual({
          kind: "text",
          data: '{"peer":"online"}',
        });
        pc2.send(new Uint8Array([42]));
        expect(await phone2.next()).toEqual({
          kind: "binary",
          data: new Uint8Array([42]),
        });

        // Legitimate peer with matching proof still has full mailbox access.
        expect(
          (
            await h.http(`/v1/mailbox/${roomHijack}/stats`, "GET", {
              headers: hdrs(P1),
            })
          ).status,
        ).toBe(200);
      });
    });
  });
}
