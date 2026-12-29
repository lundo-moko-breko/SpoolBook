/** Vault pictures this window already has, so going back to a model or to the
 *  list shows them at once instead of asking for them again. */

interface Kept {
  src: string;
  at: number;
}

/** About this many characters of pictures are kept (they are data URLs). */
const ROOM = 60_000_000;
/** Kept pictures older than this still show, and are asked for again behind them. */
const FRESH_MS = 5 * 60_000;

export class PictureShelf {
  private kept = new Map<string, Kept>();
  private asking = new Map<string, Promise<string | null>>();
  private used = 0;

  private room: number;
  private fresh: number;
  private now: () => number;

  constructor(room = ROOM, fresh = FRESH_MS, now: () => number = Date.now) {
    this.room = room;
    this.fresh = fresh;
    this.now = now;
  }

  /** The picture, if it's here. */
  peek(key: string): string | undefined {
    return this.kept.get(key)?.src;
  }

  /** The picture from here, or from `ask`. Two askers share one request. */
  get(key: string, ask: () => Promise<string | null>): Promise<string | null> {
    const k = this.kept.get(key);
    if (k && this.now() - k.at < this.fresh) {
      // The newest used goes last, so the longest unused is let go first.
      this.kept.delete(key);
      this.kept.set(key, k);
      return Promise.resolve(k.src);
    }
    const going = this.asking.get(key);
    if (going) return going;
    const p = ask()
      .then((src) => {
        if (src) this.put(key, src);
        else this.drop(key);
        return src;
      })
      .finally(() => this.asking.delete(key));
    this.asking.set(key, p);
    return p;
  }

  private drop(key: string) {
    const k = this.kept.get(key);
    if (!k) return;
    this.used -= k.src.length;
    this.kept.delete(key);
  }

  private put(key: string, src: string) {
    this.drop(key);
    if (src.length > this.room / 4) return;
    this.kept.set(key, { src, at: this.now() });
    this.used += src.length;
    for (const old of this.kept.keys()) {
      if (this.used <= this.room) break;
      this.drop(old);
    }
  }
}

/** One picture of one model as it is now: `stamp` changes when the picture may have. */
export const pictureKey = (id: string, path: string | undefined, stamp: string | undefined, small = false) =>
  JSON.stringify([id, path ?? "", stamp ?? "", small]);
