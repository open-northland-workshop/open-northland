/** numpy's `default_rng(1)`, which chose the patches of the ground pages; the same numbers give the same pages. */
const MASK = (1n << 128n) - 1n;
const LOW = (1n << 64n) - 1n;
const MULTIPLIER = 0x2360ed051fc65da44385df649fccf645n;
const START = 207833532711051698738587646355624148094n;
const INCREMENT = 194290289479364712180083596243593368443n;
/** Above this many values a large draw shuffles a list of them all instead of keeping a set of the drawn. */
const LARGE = 10_000;
const SHARE = 50;

export class Random {
  #state = START;
  #half: number | undefined;

  /** 32 random bits: the lower half of a 64-bit number, then its upper half. */
  #next(): number {
    if (this.#half !== undefined) {
      const half = this.#half;
      this.#half = undefined;
      return half;
    }
    this.#state = (this.#state * MULTIPLIER + INCREMENT) & MASK;
    const mixed = (this.#state >> 64n) ^ (this.#state & LOW);
    const turn = this.#state >> 122n;
    const bits = ((mixed >> turn) | (mixed << (64n - turn))) & LOW;
    this.#half = Number(bits >> 32n);
    return Number(bits & 0xffffffffn);
  }

  /** A whole number from 0 to `last`, each as likely. */
  upTo(last: number): number {
    if (!last) return 0;
    const count = last + 1;
    const refused = (2 ** 32 - count) % count;
    for (;;) {
      const product = BigInt(this.#next()) * BigInt(count);
      if (Number(product & 0xffffffffn) >= refused) return Number(product >> 32n);
    }
  }

  #shuffle(list: number[], first: number): void {
    for (let i = list.length - 1; i >= first; i--) {
      const j = this.upTo(i);
      [list[i], list[j]] = [list[j] as number, list[i] as number];
    }
  }

  /** `size` different numbers below `count`. */
  choose(count: number, size: number): number[] {
    if (count > LARGE && size > Math.floor(count / SHARE)) {
      const all = Array.from({ length: count }, (_, i) => i);
      this.#shuffle(all, Math.max(count - size, 1));
      return all.slice(count - size);
    }
    const drawn = new Set<number>();
    for (let last = count - size; last < count; last++) {
      const value = this.upTo(last);
      drawn.add(drawn.has(value) ? last : value);
    }
    const out = [...drawn];
    this.#shuffle(out, 1);
    return out;
  }
}
