/** Lists of the files of a source folder or archive, with their sums, kept in `.cache/sources/` between runs. */
import { type BigIntStats, closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type Item, listLib, listZip, type ReadAt, readItem } from './archive.ts';
import { codeOf, recall, store } from './cache.ts';
import { sha256 } from './util.ts';

export interface Sum {
  readonly size: number;
  readonly sha256: string;
}
export interface Entry {
  readonly path: string;
  read(): Buffer;
  /** Size and checksum, known without reading a file that is as it was. */
  measure(): Sum;
  /** The files inside, for a `.lib` archive. */
  parts(): Entry[];
}

/** An archive's file; `items` are those of a `.lib` inside a ZIP. */
interface Listed extends Item {
  sha256?: string;
  items?: Listed[];
}
interface OnDisk {
  /** Size, times and number of the file; any change of its content changes one of them. */
  readonly stamp: string;
  readonly size: number;
  sha256?: string;
  items?: Listed[];
}
interface Kept {
  readonly files: Record<string, OnDisk>;
}

/** The code that says what a listing holds. */
const CODE = ['src/archive.ts', 'src/cache.ts', 'src/listing.ts', 'src/util.ts'];
/** A file changed this shortly ago may change again without another time, as disks count time in steps of up to two seconds. */
const UNSURE = 3000;
/** A source may be a clone; as a submodule or worktree it holds a file of this name. */
const GIT = '.git';

const stampOf = ({ size, mtimeNs, ctimeNs, ino }: BigIntStats): string =>
  `${size} ${mtimeNs} ${ctimeNs} ${ino}`;

/** One folder or archive as it is now. What is kept about a file counts only while its stamp is the same. */
export class Place {
  private readonly path: string;
  private readonly cache: string;
  readonly zip: boolean;
  private readonly files = new Map<string, OnDisk>();
  private readonly unsure = new Set<string>();
  private readonly handles = new Map<string, number>();
  private changed = false;

  /** With `fresh` nothing kept is believed. */
  constructor(root: string, path: string, fresh = false) {
    this.path = path;
    this.cache = join(root, '.cache', 'sources', sha256(path));
    this.zip = !statSync(path).isDirectory();
    const old = fresh ? undefined : recall<Kept>(this.cache, codeOf(CODE));
    const known = new Map(Object.entries(old?.files ?? {}));
    const look = (name: string) => {
      const now = Date.now();
      const stat = statSync(this.fileOf(name), { bigint: true });
      const stamp = stampOf(stat);
      const before = known.get(name);
      if (before?.stamp === stamp) this.files.set(name, before);
      else {
        this.files.set(name, { stamp, size: Number(stat.size) });
        this.changed = true;
      }
      const recent = (time: bigint) => Number(time / 1_000_000n) > now - UNSURE;
      if (recent(stat.mtimeNs) || recent(stat.ctimeNs)) this.unsure.add(name);
    };
    const walk = (prefix: string) => {
      for (const entry of readdirSync(join(path, prefix), { withFileTypes: true })) {
        if (entry.name === GIT) continue;
        if (entry.isDirectory()) walk(`${prefix}${entry.name}/`);
        else if (entry.isFile()) look(prefix + entry.name);
      }
    };
    if (this.zip) look('');
    else walk('');
    if (known.size !== this.files.size) this.changed = true;
  }

  entries(): Entry[] {
    if (!this.zip) return [...this.files].map(([name, file]) => this.loose(name, file));
    const file = this.files.get('') as OnDisk;
    if (!file.items) {
      file.items = listZip(this.readerOf(''), file.size, this.path);
      this.changed = true;
    }
    return file.items.map((item) => this.packed(item, () => readItem(this.readerOf(''), item, this.path)));
  }

  /** Write down what is known now, for the next run. */
  keep(): void {
    if (!this.changed) return;
    store(this.cache, codeOf(CODE), {
      files: Object.fromEntries([...this.files].filter(([name]) => !this.unsure.has(name))),
    } satisfies Kept);
    this.changed = false;
  }

  private fileOf(name: string): string {
    return name ? join(this.path, name) : this.path;
  }
  private same(name: string, handle: number): void {
    if (stampOf(fstatSync(handle, { bigint: true })) !== this.files.get(name)?.stamp)
      throw new Error(`${this.fileOf(name)} changed while it was read; run the command again`);
  }
  /** Archives stay open for the whole run, since many of their files are read. */
  private readerOf(name: string): ReadAt {
    return (at, size) => {
      let handle = this.handles.get(name);
      if (handle === undefined) {
        handle = openSync(this.fileOf(name), 'r');
        this.handles.set(name, handle);
      }
      const data = readAt(handle, at, size, this.fileOf(name));
      this.same(name, handle);
      return data;
    };
  }
  private loose(name: string, file: OnDisk): Entry {
    const read = () => {
      const handle = openSync(this.fileOf(name), 'r');
      try {
        const data = readAt(handle, 0, file.size, this.fileOf(name));
        this.same(name, handle);
        return data;
      } finally {
        closeSync(handle);
      }
    };
    return {
      path: name,
      read,
      measure: () => this.sum(file, read),
      parts: () => {
        if (!file.items) {
          const data = read();
          file.items = listLib(data);
          file.sha256 = sha256(data);
          this.changed = true;
        }
        return file.items.map((item) => this.packed(item, () => this.readerOf(name)(item.at, item.size)));
      },
    };
  }
  private packed(item: Listed, read: () => Buffer): Entry {
    return {
      path: item.path,
      read,
      measure: () => this.sum(item, read),
      parts: () => {
        let whole: Buffer | undefined;
        const all = () => (whole ??= read());
        if (!item.items) {
          item.items = listLib(all());
          this.changed = true;
        }
        return item.items.map((part) =>
          this.packed(part, () => all().subarray(part.at, part.at + part.size)),
        );
      },
    };
  }
  private sum(of: { size: number; sha256?: string }, read: () => Buffer): Sum {
    if (!of.sha256) {
      of.sha256 = sha256(read());
      this.changed = true;
    }
    return { size: of.size, sha256: of.sha256 };
  }
}

function readAt(handle: number, at: number, size: number, file: string): Buffer {
  const data = Buffer.allocUnsafeSlow(size);
  for (let done = 0; done < size; ) {
    const count = readSync(handle, data, done, size - done, at + done);
    if (count === 0) throw new Error(`${file}: truncated`);
    done += count;
  }
  return data;
}
