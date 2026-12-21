import { getMascotDefinition } from "./registry";
import type { MascotId } from "./types";

export type CachedAtlasSource = HTMLImageElement | ImageBitmap;

interface CacheEntry {
  id: MascotId;
  source: CachedAtlasSource;
  bytesEstimate: number;
  lastUsed: number;
}

/**
 * Cache LRU compartilhado para atlas WebP V3 decodificados.
 * - Carrega sob demanda apenas o personagem exibido (nunca os 19 na inicialização).
 * - Deduplica downloads/decodificações concorrentes.
 * - Limita quantidade de atlas simultâneos na memória (padrão: 8 × ~2,3 MB = ~18 MB).
 * - Falha segura: marca o ID em `failed` e retorna null (o chamador usa fallback clássico/pixel).
 */
export class MascotSpriteCache {
  private readonly entries = new Map<MascotId, CacheEntry>();
  private readonly inflight = new Map<
    MascotId,
    Promise<CachedAtlasSource | null>
  >();
  private readonly failed = new Set<MascotId>();
  private readonly readyListeners = new Set<(id: MascotId) => void>();
  private maxEntries: number;
  private tick = 0;

  constructor(maxEntries = 8) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  get size(): number {
    return this.entries.size;
  }

  get estimatedBytes(): number {
    let total = 0;
    for (const e of this.entries.values()) total += e.bytesEstimate;
    return total;
  }

  setMaxEntries(limit: number): void {
    this.maxEntries = Math.max(1, limit);
    this.evictIfNeeded();
  }

  onReady(listener: (id: MascotId) => void): () => void {
    this.readyListeners.add(listener);
    return () => {
      this.readyListeners.delete(listener);
    };
  }

  getIfReady(id: MascotId): CachedAtlasSource | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    entry.lastUsed = ++this.tick;
    return entry.source;
  }

  /** Garante que o atlas está carregando (sem bloquear a renderização atual). */
  request(id: MascotId): CachedAtlasSource | null {
    const ready = this.getIfReady(id);
    if (ready) return ready;
    if (this.failed.has(id) || this.inflight.has(id)) return null;
    if (typeof Image === "undefined") return null;

    void this.load(id);
    return null;
  }

  load(id: MascotId): Promise<CachedAtlasSource | null> {
    const ready = this.getIfReady(id);
    if (ready) return Promise.resolve(ready);
    if (this.failed.has(id)) return Promise.resolve(null);

    const existing = this.inflight.get(id);
    if (existing) return existing;

    if (typeof Image === "undefined") {
      return Promise.resolve(null);
    }

    const def = getMascotDefinition(id);
    const promise = new Promise<CachedAtlasSource | null>((resolve) => {
      const img = new Image();
      img.decoding = "async";
      const finish = (source: CachedAtlasSource | null) => {
        this.inflight.delete(id);
        if (!source) {
          this.failed.add(id);
          resolve(null);
          return;
        }
        const bytesEstimate =
          def.frameWidth * def.cols * def.frameHeight * def.rows * 4;
        this.entries.set(id, {
          id,
          source,
          bytesEstimate,
          lastUsed: ++this.tick,
        });
        this.evictIfNeeded();
        for (const fn of this.readyListeners) fn(id);
        resolve(source);
      };
      img.onload = () => finish(img);
      img.onerror = () => finish(null);
      img.src = def.atlasUrl;
    });

    this.inflight.set(id, promise);
    return promise;
  }

  markFailed(id: MascotId): void {
    this.failed.add(id);
    this.remove(id);
  }

  clearFailure(id: MascotId): void {
    this.failed.delete(id);
  }

  remove(id: MascotId): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if ("close" in entry.source && typeof entry.source.close === "function") {
      entry.source.close();
    }
    this.entries.delete(id);
  }

  clear(): void {
    for (const id of [...this.entries.keys()]) {
      this.remove(id);
    }
    this.inflight.clear();
  }

  resetForTests(): void {
    this.clear();
    this.failed.clear();
    this.readyListeners.clear();
    this.tick = 0;
  }

  private evictIfNeeded(): void {
    while (this.entries.size > this.maxEntries) {
      let oldestId: MascotId | null = null;
      let oldestTick = Number.POSITIVE_INFINITY;
      for (const [id, entry] of this.entries) {
        if (entry.lastUsed < oldestTick) {
          oldestTick = entry.lastUsed;
          oldestId = id;
        }
      }
      if (oldestId === null) break;
      this.remove(oldestId);
    }
  }
}

export const sharedMascotCache = new MascotSpriteCache(8);
