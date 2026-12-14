// The same relay in plain Node (the `ws` package): the twin of src/index.ts + src/room.ts. It enforces the same rules from the
// same code (src/protocol.ts) so the Rust and Kotlin clients can be tested against a real server without Cloudflare, and so
// the relay can be self-hosted on a small server behind a TLS proxy (docs/RELAY_LINK.md). Erasable TypeScript only:
//
//   ACCESS_KEY=<key> PORT=8787 node android/relay/tools/dev-relay.ts
//
// It listens on plain ws:// (put a TLS terminator in front of it for the internet). Like the Worker it stores nothing,
// logs nothing and fails closed without an access key.

import { createServer, type IncomingMessage } from "node:http";
import { pathToFileURL } from "node:url";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { MemoryMailboxStorage, handleMailboxHttp } from "../src/mailbox.ts";
import {
  Bucket,
  MAX_FRAME,
  PEER_OFFLINE,
  PEER_ONLINE,
  RATE_BURST,
  RATE_PER_SECOND,
  SUBPROTOCOL,
  accessGeneration,
  accessKeyOk,
  joinVerifier,
  otherRole,
  parseJoinProof,
  parseMailboxJoinHeader,
  parseMailboxRequest,
  parseRoomRequest,
  type Role,
} from "../src/protocol.ts";

interface Peer {
  ws: WebSocket;
  role: Role;
  verifier: string;
  gen: string;
  bucket: Bucket;
  replaced: boolean;
}

const MAX_CONNECT_IPS = 10_000;
const DEFAULT_MAX_MAILBOXES = 1_000;

export interface Relay {
  port: number;
  /** Change (or remove) the access key while running, as `wrangler secret put` does. */
  setAccessKey(key: string | undefined): void;
  /** How many rooms have a live socket. A room with none leaves nothing behind. */
  rooms(): number;
  /** How many in-memory mailboxes are currently retained. */
  mailboxes(): number;
  /** How many client IP entries are currently tracked by the connect limiter. */
  trackedIps(): number;
  close(): Promise<void>;
}

export async function startRelay(
  options: {
    port?: number;
    host?: string;
    accessKey?: string;
    connectsPerMinute?: number;
    maxMailboxes?: number;
    maxConnectIps?: number;
  } = {},
): Promise<Relay> {
  let accessKey = options.accessKey;
  let cachedAccessKey: string | undefined;
  let cachedAccessGen: string | undefined;
  const currentAccessGen = async (): Promise<string> => {
    const key = accessKey;
    if (cachedAccessGen !== undefined && key === cachedAccessKey) {
      return cachedAccessGen;
    }
    const gen = await accessGeneration(key);
    cachedAccessKey = key;
    cachedAccessGen = gen;
    return gen;
  };
  const maxMailboxes = options.maxMailboxes ?? DEFAULT_MAX_MAILBOXES;
  const maxConnectIps = options.maxConnectIps ?? MAX_CONNECT_IPS;
  const rooms = new Map<
    string,
    Partial<Record<Role, Peer>> & { verifier?: string }
  >();
  const mailboxes = new Map<string, MemoryMailboxStorage>();
  const connects = new Map<string, number[]>();

  const recordConnect = (ip: string, limit: number): boolean => {
    const now = Date.now();
    const recent = (connects.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= limit) {
      connects.delete(ip);
      connects.set(ip, recent);
      return false;
    }
    connects.delete(ip);
    connects.set(ip, [...recent, now]);
    if (connects.size > maxConnectIps) {
      for (const [k, times] of connects) {
        if (times.every((t) => now - t >= 60_000)) {
          connects.delete(k);
        }
      }
      while (connects.size > maxConnectIps) {
        const oldest = connects.keys().next().value;
        if (oldest === undefined) break;
        connects.delete(oldest);
      }
    }
    return true;
  };

  const getMailbox = (
    roomId: string,
    create: boolean,
  ): MemoryMailboxStorage => {
    const existing = mailboxes.get(roomId);
    if (existing) {
      // Refresh LRU insertion order.
      mailboxes.delete(roomId);
      mailboxes.set(roomId, existing);
      return existing;
    }
    const fresh = new MemoryMailboxStorage();
    if (create) {
      mailboxes.set(roomId, fresh);
      while (mailboxes.size > maxMailboxes) {
        const oldest = mailboxes.keys().next().value;
        if (oldest === undefined) break;
        mailboxes.delete(oldest);
      }
    }
    return fresh;
  };
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME, // a larger frame closes the socket with 1009
    handleProtocols: () => SUBPROTOCOL,
  });

  const refuse = (socket: Duplex, status: number, text: string) => {
    socket.write(
      `HTTP/1.1 ${status} ${text}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
    );
    socket.destroy();
  };

  const readReqBody = (
    req: IncomingMessage,
    limit: number,
  ): Promise<Uint8Array | "too_large"> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > limit) {
          resolve("too_large");
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
      req.on("error", reject);
    });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://relay.invalid");
    const method = req.method ?? "GET";
    if (url.pathname === "/") {
      if (method === "GET") {
        res
          .writeHead(200, { "content-type": "text/plain" })
          .end("Coucou link relay");
      } else {
        res.writeHead(405).end();
      }
      return;
    }

    const action = url.pathname.startsWith("/v1/mailbox/")
      ? parseMailboxRequest(url, method)
      : null;
    if (action === "method") {
      res.writeHead(405).end();
      return;
    }
    if (!action) {
      res.writeHead(404).end();
      return;
    }
    if (options.connectsPerMinute) {
      const ip = req.socket.remoteAddress ?? "unknown";
      if (!recordConnect(ip, options.connectsPerMinute)) {
        res.writeHead(429).end();
        return;
      }
    }
    if (!(await accessKeyOk(accessKey, req.headers.authorization ?? null))) {
      res.writeHead(401).end();
      return;
    }
    const joinHeader = parseMailboxJoinHeader(
      (req.headers["x-lumen-join"] as string | undefined) ?? null,
    );
    if (!joinHeader) {
      res.writeHead(400).end();
      return;
    }

    let rawBody: Uint8Array | undefined;
    if (method === "POST") {
      const read = await readReqBody(req, MAX_FRAME + 1024);
      if (read === "too_large") {
        res.writeHead(413).end();
        return;
      }
      rawBody = read;
    }

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    const webReq = new Request(url.toString(), {
      method,
      headers,
      body: method === "POST" ? Buffer.from(rawBody ?? []) : undefined,
    });

    const verifier = await joinVerifier(joinHeader);
    const room = rooms.get(action.room);
    const live = room
      ? [room.pc, room.phone].filter((p): p is Peer =>
          Boolean(p && !p.replaced && p.ws.readyState === p.ws.OPEN),
        )
      : [];
    if (live.length > 0 && live[0].verifier !== verifier) {
      res.writeHead(403).end();
      return;
    }

    const shouldCreate =
      action.kind === "revoke" ||
      (action.kind === "messages" && action.method === "POST");
    const store = getMailbox(action.room, shouldCreate);

    const response = await handleMailboxHttp(
      webReq,
      action,
      verifier,
      store,
      () => {
        const r = rooms.get(action.room);
        if (!r) return;
        for (const peer of [r.pc, r.phone]) {
          if (peer && !peer.replaced) {
            try {
              peer.ws.close(1008, "revoked");
            } catch {
              /* already closed */
            }
          }
        }
      },
    );

    const outHeaders: Record<string, string> = {};
    response.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    res
      .writeHead(response.status, outHeaders)
      .end(Buffer.from(await response.arrayBuffer()));
  });

  server.on("upgrade", async (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://relay.invalid");
    const target = req.method === "GET" ? parseRoomRequest(url) : null;
    if (!target) return refuse(socket, 404, "Not Found");
    if (options.connectsPerMinute) {
      const ip = req.socket.remoteAddress ?? "unknown";
      if (!recordConnect(ip, options.connectsPerMinute))
        return refuse(socket, 429, "Too Many Requests");
    }
    if (!(await accessKeyOk(accessKey, req.headers.authorization ?? null)))
      return refuse(socket, 401, "Unauthorized");
    const proof = parseJoinProof(
      (req.headers["sec-websocket-protocol"] as string | undefined) ?? null,
    );
    if (!proof) return refuse(socket, 400, "Bad Request");
    const verifier = await joinVerifier(proof);
    const gen = await currentAccessGen();

    wss.handleUpgrade(req, socket, head, (ws) => {
      const persisted = mailboxes.get(target.room)?.loadMeta();
      if (persisted?.revoked) {
        ws.close(1008, "revoked");
        return;
      }
      if (persisted && persisted.joinVerifier !== verifier) {
        ws.close(1008, "join proof");
        return;
      }
      const room = rooms.get(target.room) ?? {};
      const live = (
        Object.values(room).filter((v) => typeof v === "object") as Peer[]
      ).filter((p) => !p.replaced);
      if (live.length > 0 && live[0].verifier !== verifier) {
        ws.close(1008, "join proof");
        return;
      }
      const old = room[target.role];
      if (old) {
        old.replaced = true;
        old.ws.close(1000, "replaced");
      }
      const me: Peer = {
        ws,
        role: target.role,
        verifier,
        gen,
        bucket: new Bucket(RATE_PER_SECOND, RATE_BURST),
        replaced: false,
      };
      room[target.role] = me;
      rooms.set(target.room, room);
      const peer = room[otherRole(target.role)];
      if (peer && !peer.replaced && peer.ws.readyState === peer.ws.OPEN) {
        ws.send(PEER_ONLINE);
        peer.ws.send(PEER_ONLINE);
      }

      const onMessage = async (data: WebSocket.RawData, isBinary: boolean) => {
        if ((await currentAccessGen()) !== me.gen || !me.gen)
          return ws.close(1008, "access key changed");
        if (!isBinary) {
          if (data.toString() === "ping") return ws.send("pong"); // the platform's auto-response in the Worker
          return ws.close(1003, "binary only");
        }
        const frame = Buffer.isBuffer(data)
          ? data
          : Buffer.concat(data as Buffer[]);
        if (frame.length > MAX_FRAME) return ws.close(1009, "too big");
        if (!me.bucket.take()) return ws.close(1008, "rate");
        const other = room[otherRole(me.role)];
        if (!other || other.replaced || other.ws.readyState !== other.ws.OPEN)
          return ws.send(PEER_OFFLINE);
        other.ws.send(frame, { binary: true });
      };
      // One message at a time: the await above would otherwise let a burst overtake itself, which the Worker never does.
      let turn: Promise<void> = Promise.resolve();
      ws.on("message", (data, isBinary) => {
        turn = turn.then(() => onMessage(data, isBinary)).catch(() => {});
      });

      const left = () => {
        if (room[me.role] === me) delete room[me.role];
        if (!room.pc && !room.phone) rooms.delete(target.room);
        if (me.replaced) return;
        const other = room[otherRole(me.role)];
        if (other && !other.replaced && other.ws.readyState === other.ws.OPEN)
          other.ws.send(PEER_OFFLINE);
      };
      ws.on("close", left);
      ws.on("error", left);
    });
  });

  await new Promise<void>((resolve) =>
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1", resolve),
  );
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    setAccessKey: (key) => {
      accessKey = key;
    },
    rooms: () => rooms.size,
    mailboxes: () => mailboxes.size,
    trackedIps: () => connects.size,
    close: () =>
      new Promise<void>((resolve) => {
        for (const c of wss.clients) c.terminate();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const relay = await startRelay({
    port: Number(process.env.PORT ?? 8787),
    host: process.env.HOST ?? "0.0.0.0",
    accessKey: process.env.ACCESS_KEY,
    connectsPerMinute: 30,
  });
  if (!process.env.ACCESS_KEY)
    process.stderr.write(
      "ACCESS_KEY is not set: every room request will be refused (fail closed)\n",
    );
  process.stdout.write(
    `Coucou link relay (Node) listening on port ${relay.port}\n`,
  );
}
