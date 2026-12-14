// One room = one Durable Object, named by the room id. At most one live socket per role (pc, phone); frames from one go to
// the other as they are. It never parses, buffers or stores a frame. Hibernation API: an idle room costs nothing.
//
// Everything it remembers lives in the sockets' attachments (hibernation state, not storage): the role, the join verifier
// and the access-key generation the socket was admitted under. When the last socket is gone, nothing is left.

import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";
import {
  handleMailboxHttp,
  type DailyCounters,
  type MailboxMeta,
  type MailboxStorage,
  type StoredMailboxMessage,
} from "./mailbox";
import {
  Bucket,
  MAX_FRAME,
  PEER_OFFLINE,
  PEER_ONLINE,
  RATE_BURST,
  RATE_PER_SECOND,
  SUBPROTOCOL,
  accessGeneration,
  joinVerifier,
  otherRole,
  parseJoinProof,
  parseMailboxJoinHeader,
  parseMailboxRequest,
  parseRoomRequest,
  type Role,
} from "./protocol";

interface Attachment {
  role: Role;
  verifier: string;
  gen: string;
  replaced?: boolean;
}

const OPEN = 1;
const DAILY_USAGE_RETENTION_DAYS = 30;

function dailyUsageCutoff(day: string): string {
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(ms)) return day;
  return new Date(ms - DAILY_USAGE_RETENTION_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

export class Room extends DurableObject<Env> {
  /** Token buckets live in memory only: a room that hibernated has no flood in progress. */
  private readonly buckets = new Map<WebSocket, Bucket>();
  private readonly mailboxStore: SqliteMailboxStorage;
  private cachedAccessKey: string | undefined;
  private cachedAccessGen: string | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.mailboxStore = new SqliteMailboxStorage(ctx.storage.sql);
    // The platform answers this itself, without waking the room: the clients' heartbeat.
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  private async currentAccessGen(): Promise<string> {
    const key = this.env.ACCESS_KEY;
    if (this.cachedAccessGen !== undefined && key === this.cachedAccessKey) {
      return this.cachedAccessGen;
    }
    const gen = await accessGeneration(key);
    this.cachedAccessKey = key;
    this.cachedAccessGen = gen;
    return gen;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/v1/mailbox/")) {
      const action = parseMailboxRequest(url, request.method);
      if (action === "method") return new Response(null, { status: 405 });
      const proof = parseMailboxJoinHeader(request.headers.get("X-Lumen-Join"));
      if (!action || !proof) return new Response(null, { status: 400 });
      const verifier = await joinVerifier(proof);
      const live = this.live();
      if (live.length > 0 && attachmentOf(live[0]).verifier !== verifier) {
        return new Response(null, { status: 403 });
      }
      return handleMailboxHttp(
        request,
        action,
        verifier,
        this.mailboxStore,
        () => {
          for (const ws of this.ctx.getWebSockets()) {
            try {
              ws.close(1008, "revoked");
            } catch {
              /* already closed */
            }
          }
        },
      );
    }

    const target = parseRoomRequest(url);
    const proof = parseJoinProof(request.headers.get("Sec-WebSocket-Protocol"));
    if (
      !target ||
      !proof ||
      request.headers.get("Upgrade")?.toLowerCase() !== "websocket"
    )
      return new Response(null, { status: 400 });

    const verifier = await joinVerifier(proof);
    const persisted = this.mailboxStore.loadMeta();
    const gen = await this.currentAccessGen();
    const live = this.live();
    const wrongProof =
      (live.length > 0 && attachmentOf(live[0]).verifier !== verifier) ||
      (persisted !== null && persisted.joinVerifier !== verifier);

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    if (persisted?.revoked) {
      server.accept();
      server.close(1008, "revoked");
      return new Response(null, {
        status: 101,
        webSocket: client,
        headers: { "Sec-WebSocket-Protocol": SUBPROTOCOL },
      });
    }
    if (wrongProof) {
      // The room is held by someone else's key. Accept, then say why, so the client can show "room is taken".
      server.accept();
      server.close(1008, "join proof");
      return new Response(null, {
        status: 101,
        webSocket: client,
        headers: { "Sec-WebSocket-Protocol": SUBPROTOCOL },
      });
    }

    // A new socket for a role replaces the old one of that role.
    for (const old of live) {
      const att = attachmentOf(old);
      if (att.role === target.role) {
        old.serializeAttachment({ ...att, replaced: true });
        old.close(1000, "replaced");
      }
    }

    this.ctx.acceptWebSocket(server, [target.role]);
    server.serializeAttachment({
      role: target.role,
      verifier,
      gen,
    } satisfies Attachment);
    const peer = this.peerOf(target.role, server);
    if (peer) {
      server.send(PEER_ONLINE);
      peer.send(PEER_ONLINE);
    }
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": SUBPROTOCOL },
    });
  }

  async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    const att = attachmentOf(ws);
    // The key the socket was admitted under must still be the configured one (rotation closes live sockets here).
    if (!att.gen || att.gen !== (await this.currentAccessGen())) {
      ws.close(1008, "access key changed");
      return;
    }
    // "ping" never gets here (the platform answers it). Nothing else may be text.
    if (typeof message === "string") {
      ws.close(1003, "binary only");
      return;
    }
    if (message.byteLength > MAX_FRAME) {
      ws.close(1009, "too big");
      return;
    }
    let bucket = this.buckets.get(ws);
    if (!bucket) {
      bucket = new Bucket(RATE_PER_SECOND, RATE_BURST);
      this.buckets.set(ws, bucket);
    }
    if (!bucket.take()) {
      ws.close(1008, "rate");
      return;
    }
    const peer = this.peerOf(att.role, ws);
    if (!peer) {
      ws.send(PEER_OFFLINE); // nothing is buffered: the frame is dropped
      return;
    }
    peer.send(message);
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    _reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    this.gone(ws);
    try {
      ws.close(
        code >= 1000 && code <= 1011 && code !== 1005 && code !== 1006
          ? code
          : 1000,
        "",
      );
    } catch {
      /* already closed */
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.gone(ws);
  }

  // ── helpers ────────────────────────────────────────────────────────────────────

  private live(): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((w) => w.readyState === OPEN && !attachmentOf(w).replaced);
  }

  private peerOf(role: Role, except: WebSocket): WebSocket | undefined {
    return this.ctx
      .getWebSockets(otherRole(role))
      .find(
        (w) =>
          w !== except && w.readyState === OPEN && !attachmentOf(w).replaced,
      );
  }

  /** A socket left: forget its bucket, and tell the other side unless the same role is still here (a replacement). */
  private gone(ws: WebSocket): void {
    this.buckets.delete(ws);
    const att = attachmentOf(ws);
    if (att.replaced) return;
    const sameRoleStillHere = this.ctx
      .getWebSockets(att.role)
      .some(
        (w) => w !== ws && w.readyState === OPEN && !attachmentOf(w).replaced,
      );
    if (sameRoleStillHere) return;
    this.peerOf(att.role, ws)?.send(PEER_OFFLINE);
  }
}

function attachmentOf(ws: WebSocket): Attachment {
  return (ws.deserializeAttachment() ?? {
    role: "pc",
    verifier: "",
    gen: "",
  }) as Attachment;
}

class SqliteMailboxStorage implements MailboxStorage {
  private readonly sql: SqlStorage;
  private lastPrunedDay: string | null = null;
  private tablesExist: boolean | null = null;

  constructor(sql: SqlStorage) {
    this.sql = sql;
  }

  private pruneOldDailyUsage(day: string): void {
    if (this.lastPrunedDay === day) return;
    this.sql.exec(
      "DELETE FROM mailbox_daily_usage WHERE day < ?",
      dailyUsageCutoff(day),
    );
    this.lastPrunedDay = day;
  }

  private hasTables(): boolean {
    if (this.tablesExist !== null) return this.tablesExist;
    const rows = this.sql
      .exec<{ ok: number }>(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'mailbox_meta'",
      )
      .toArray();
    if (rows.length > 0) {
      // Backfill covering indexes once for rooms created before this schema revision.
      this.sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_mailbox_recipient_seq
          ON mailbox_messages(recipient, seq, created_at, size_bytes);
        CREATE INDEX IF NOT EXISTS idx_mailbox_created_at
          ON mailbox_messages(created_at);
      `);
      this.tablesExist = true;
      return true;
    }
    this.tablesExist = false;
    return false;
  }

  private ensureTables(): void {
    if (this.tablesExist === true) return;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS mailbox_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        join_verifier TEXT NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0,
        next_seq INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS mailbox_messages (
        seq INTEGER PRIMARY KEY,
        recipient TEXT NOT NULL,
        msg_id TEXT,
        size_bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        payload BLOB NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mailbox_msg_dedup
        ON mailbox_messages(recipient, msg_id)
        WHERE msg_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_mailbox_recipient_seq
        ON mailbox_messages(recipient, seq, created_at, size_bytes);
      CREATE INDEX IF NOT EXISTS idx_mailbox_created_at
        ON mailbox_messages(created_at);
      CREATE TABLE IF NOT EXISTS mailbox_daily_usage (
        day TEXT PRIMARY KEY,
        writes INTEGER NOT NULL DEFAULT 0,
        requests INTEGER NOT NULL DEFAULT 0,
        enqueued_bytes INTEGER NOT NULL DEFAULT 0
      );
    `);
    this.tablesExist = true;
  }

  private bumpDaily(
    day: string,
    writesDelta: number,
    reqDelta: number,
    bytesDelta: number,
  ): DailyCounters {
    if (writesDelta > 0 || reqDelta > 0 || bytesDelta > 0) {
      const row = this.sql
        .exec<{
          day: string;
          writes: number;
          requests: number;
          enqueued_bytes: number;
        }>(
          `INSERT INTO mailbox_daily_usage (day, writes, requests, enqueued_bytes)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(day) DO UPDATE SET
             writes = writes + excluded.writes,
             requests = requests + excluded.requests,
             enqueued_bytes = enqueued_bytes + excluded.enqueued_bytes
           RETURNING day, writes, requests, enqueued_bytes`,
          day,
          writesDelta,
          reqDelta,
          bytesDelta,
        )
        .one();
      if (writesDelta > 0) {
        this.pruneOldDailyUsage(day);
      }
      return {
        day: row.day,
        writes: row.writes,
        requests: row.requests,
        enqueuedBytes: row.enqueued_bytes,
      };
    }
    return this.getDaily(day);
  }

  private getDaily(day: string): DailyCounters {
    const row = this.sql
      .exec<{
        day: string;
        writes: number;
        requests: number;
        enqueued_bytes: number;
      }>(
        "SELECT day, writes, requests, enqueued_bytes FROM mailbox_daily_usage WHERE day = ?",
        day,
      )
      .toArray()[0];
    return row
      ? {
          day: row.day,
          writes: row.writes,
          requests: row.requests,
          enqueuedBytes: row.enqueued_bytes,
        }
      : { day, writes: 0, requests: 0, enqueuedBytes: 0 };
  }

  loadMeta(): MailboxMeta | null {
    if (!this.hasTables()) return null;
    const row = this.sql
      .exec<{ join_verifier: string; revoked: number; next_seq: number }>(
        "SELECT join_verifier, revoked, next_seq FROM mailbox_meta WHERE id = 1",
      )
      .toArray()[0];
    if (!row) return null;
    return {
      joinVerifier: row.join_verifier,
      revoked: row.revoked !== 0,
      nextSeq: row.next_seq,
    };
  }

  initRoom(joinVerifier: string): void {
    this.ensureTables();
    this.sql.exec(
      "INSERT OR IGNORE INTO mailbox_meta (id, join_verifier, revoked, next_seq) VALUES (1, ?, 0, 1)",
      joinVerifier,
    );
  }

  markRevoked(joinVerifier: string, day: string): DailyCounters {
    this.ensureTables();
    this.sql.exec(
      `INSERT INTO mailbox_meta (id, join_verifier, revoked, next_seq) VALUES (1, ?, 1, 1)
       ON CONFLICT(id) DO UPDATE SET revoked = 1`,
      joinVerifier,
    );
    this.sql.exec("DELETE FROM mailbox_messages");
    return this.bumpDaily(day, 2, 1, 0);
  }

  pruneExpired(cutoffMs: number, day: string): number {
    if (!this.hasTables()) return 0;
    const deleted = this.sql
      .exec<{ ok: number }>(
        "DELETE FROM mailbox_messages WHERE created_at < ? RETURNING 1 AS ok",
        cutoffMs,
      )
      .toArray().length;
    if (deleted > 0) {
      this.bumpDaily(day, 1, 0, 0);
    }
    return deleted;
  }

  findByMsgId(
    recipient: Role,
    msgId: string,
  ): { seq: number; id: string | null; createdAt: number } | null {
    if (!this.hasTables()) return null;
    const row = this.sql
      .exec<{ seq: number; msg_id: string | null; created_at: number }>(
        "SELECT seq, msg_id, created_at FROM mailbox_messages WHERE recipient = ? AND msg_id = ? LIMIT 1",
        recipient,
        msgId,
      )
      .toArray()[0];
    return row
      ? { seq: row.seq, id: row.msg_id, createdAt: row.created_at }
      : null;
  }

  pendingStats(recipient: Role): { count: number; totalRoomBytes: number } {
    if (!this.hasTables()) return { count: 0, totalRoomBytes: 0 };
    const row = this.sql
      .exec<{ c: number; b: number }>(
        `SELECT
           COALESCE(SUM(CASE WHEN recipient = ? THEN 1 ELSE 0 END), 0) AS c,
           COALESCE(SUM(size_bytes), 0) AS b
         FROM mailbox_messages`,
        recipient,
      )
      .one();
    return { count: row.c, totalRoomBytes: row.b };
  }

  insertMessage(args: {
    recipient: Role;
    msgId: string | null;
    payload: Uint8Array;
    createdAt: number;
    day: string;
    priorStats?: { count: number; totalRoomBytes: number };
  }): {
    seq: number;
    storedMessages: number;
    roomBytes: number;
    daily: DailyCounters;
  } {
    const seq = this.sql
      .exec<{ seq: number }>(
        "UPDATE mailbox_meta SET next_seq = next_seq + 1 WHERE id = 1 RETURNING next_seq - 1 AS seq",
      )
      .one().seq;
    const bytes = args.payload.buffer.slice(
      args.payload.byteOffset,
      args.payload.byteOffset + args.payload.byteLength,
    );
    this.sql.exec(
      "INSERT INTO mailbox_messages (seq, recipient, msg_id, size_bytes, created_at, payload) VALUES (?, ?, ?, ?, ?, ?)",
      seq,
      args.recipient,
      args.msgId,
      args.payload.byteLength,
      args.createdAt,
      bytes,
    );
    const daily = this.bumpDaily(args.day, 2, 1, args.payload.byteLength);
    if (args.priorStats !== undefined) {
      return {
        seq,
        storedMessages: args.priorStats.count + 1,
        roomBytes: args.priorStats.totalRoomBytes + args.payload.byteLength,
        daily,
      };
    }
    const stats = this.pendingStats(args.recipient);
    return {
      seq,
      storedMessages: stats.count,
      roomBytes: stats.totalRoomBytes,
      daily,
    };
  }

  listMessages(
    recipient: Role,
    afterSeq: number,
    limit: number,
    minCreatedAt?: number,
  ): {
    messages: StoredMailboxMessage[];
    latestSeq: number;
    pendingCount: number;
  } {
    if (!this.hasTables())
      return { messages: [], latestSeq: afterSeq, pendingCount: 0 };
    const pendingCount = this.sql
      .exec<{ c: number }>(
        "SELECT COUNT(*) AS c FROM mailbox_messages WHERE recipient = ?",
        recipient,
      )
      .one().c;
    const rows = (
      minCreatedAt !== undefined
        ? this.sql.exec<{
            seq: number;
            recipient: string;
            msg_id: string | null;
            size_bytes: number;
            created_at: number;
            payload: ArrayBuffer;
          }>(
            "SELECT seq, recipient, msg_id, size_bytes, created_at, payload FROM mailbox_messages WHERE recipient = ? AND seq > ? AND created_at >= ? ORDER BY seq ASC LIMIT ?",
            recipient,
            afterSeq,
            minCreatedAt,
            limit,
          )
        : this.sql.exec<{
            seq: number;
            recipient: string;
            msg_id: string | null;
            size_bytes: number;
            created_at: number;
            payload: ArrayBuffer;
          }>(
            "SELECT seq, recipient, msg_id, size_bytes, created_at, payload FROM mailbox_messages WHERE recipient = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
            recipient,
            afterSeq,
            limit,
          )
    ).toArray();
    const messages: StoredMailboxMessage[] = rows.map((r) => ({
      seq: r.seq,
      recipient: r.recipient === "pc" ? "pc" : "phone",
      msgId: r.msg_id,
      sizeBytes: r.size_bytes,
      createdAt: r.created_at,
      payload: new Uint8Array(r.payload),
    }));
    const latestSeq =
      messages.length > 0 ? messages[messages.length - 1].seq : afterSeq;
    return { messages, latestSeq, pendingCount };
  }

  ackUpto(
    recipient: Role,
    uptoSeq: number,
    day: string,
  ): {
    deleted: number;
    remaining: number;
    roomBytes: number;
    daily: DailyCounters;
  } {
    if (!this.hasTables())
      return {
        deleted: 0,
        remaining: 0,
        roomBytes: 0,
        daily: { day, writes: 0, requests: 1, enqueuedBytes: 0 },
      };
    const deleted = this.sql
      .exec<{ ok: number }>(
        "DELETE FROM mailbox_messages WHERE recipient = ? AND seq <= ? RETURNING 1 AS ok",
        recipient,
        uptoSeq,
      )
      .toArray().length;
    const daily =
      deleted > 0 ? this.bumpDaily(day, 2, 1, 0) : this.bumpDaily(day, 0, 1, 0);
    const stats = this.pendingStats(recipient);
    return {
      deleted,
      remaining: stats.count,
      roomBytes: stats.totalRoomBytes,
      daily,
    };
  }

  getFreePlanStats(day: string): {
    storedBytes: number;
    daily: DailyCounters;
  } {
    if (!this.hasTables()) {
      return {
        storedBytes: 0,
        daily: { day, writes: 0, requests: 0, enqueuedBytes: 0 },
      };
    }
    const row = this.sql
      .exec<{
        stored_bytes: number;
        day: string | null;
        writes: number | null;
        requests: number | null;
        enqueued_bytes: number | null;
      }>(
        `SELECT
           COALESCE((SELECT SUM(size_bytes) FROM mailbox_messages), 0) AS stored_bytes,
           u.day,
           u.writes,
           u.requests,
           u.enqueued_bytes
         FROM (SELECT 1) AS _
         LEFT JOIN mailbox_daily_usage u ON u.day = ?`,
        day,
      )
      .one();
    return {
      storedBytes: row.stored_bytes,
      daily: row.day
        ? {
            day: row.day,
            writes: row.writes ?? 0,
            requests: row.requests ?? 0,
            enqueuedBytes: row.enqueued_bytes ?? 0,
          }
        : { day, writes: 0, requests: 0, enqueuedBytes: 0 },
    };
  }

  getStats(day: string): {
    meta: MailboxMeta | null;
    pendingPc: number;
    pendingPhone: number;
    storedBytes: number;
    daily: DailyCounters;
  } {
    if (!this.hasTables()) {
      return {
        meta: null,
        pendingPc: 0,
        pendingPhone: 0,
        storedBytes: 0,
        daily: { day, writes: 0, requests: 0, enqueuedBytes: 0 },
      };
    }
    const meta = this.loadMeta();
    const agg = this.sql
      .exec<{
        pending_pc: number;
        pending_phone: number;
        stored_bytes: number;
      }>(
        `SELECT
           COALESCE(SUM(CASE WHEN recipient = 'pc' THEN 1 ELSE 0 END), 0) AS pending_pc,
           COALESCE(SUM(CASE WHEN recipient = 'phone' THEN 1 ELSE 0 END), 0) AS pending_phone,
           COALESCE(SUM(size_bytes), 0) AS stored_bytes
         FROM mailbox_messages`,
      )
      .one();
    return {
      meta,
      pendingPc: agg.pending_pc,
      pendingPhone: agg.pending_phone,
      storedBytes: agg.stored_bytes,
      daily: this.getDaily(day),
    };
  }
}
