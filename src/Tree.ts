import type { BlobHash } from './Commit'
import { Sha256Hash } from './Sha256Hash'

/** Simple data structure for mapping a `path` to a `BlobHash` */
export class Tree extends Map<string, BlobHash> {
  /** Store a single blob hash at the root path */
  static fromBlob(blob: BlobHash): Tree {
    const m = new Tree()
    m.set('', blob)
    return m
  }

  /**
   *  **toJson structure**
   * ```json
   * {
   *   "examples/a": "asdf..",
   *   "examples/b": "asdf..",
   *   "examples/c/d": "asdf.."
   * }
   * ````
   *  */
  toJson(): Record<string, string> {
    const res: Record<string, string> = {}
    for (const [path, hash] of this) {
      res[path] = hash.toHex()
    }
    return res
  }

  /** Returns `true` if `this` and `other` are the same */
  compare(other: Tree): boolean {
    if (other.size !== this.size) return false
    for (const [k, h] of other) {
      const hash = this.get(k)
      if (typeof hash === 'undefined') return false
      if (!hash.compare(h)) return false
    }
    return true
  }

  /**
   * Canonical binary encoding, deterministic by construction.
   * Paths are sorted (UTF-16 code-unit order) before serializing.
   *
   * u32be entry count, then per entry:
   * `u32be path length` + `path (UTF-8)` + `blob hash (32 bytes)`
   */
  toBytes(): Uint8Array<ArrayBuffer> {
    const entries = [...this.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )
    let total = 4 // header: u32be count
    for (const [path] of entries) {
      total += 4 + new TextEncoder().encode(path).byteLength + 32
    }
    const buf = new Uint8Array(total)
    const view = new DataView(buf.buffer)
    view.setUint32(0, entries.length) // u32be
    let offset = 4
    for (const [p, hash] of entries) {
      const path = new TextEncoder().encode(p)
      view.setUint32(offset, path.byteLength) // u32be
      offset += 4
      buf.set(path, offset)
      offset += path.byteLength
      buf.set(hash, offset)
      offset += hash.byteLength
    }
    return buf
  }

  /**
   * Parse a tree from its canonical binary encoding (see {@link toBytes})
   *
   * Returns the parsed tree and the number of bytes consumed, so callers can
   * find where the tree encoding ends (e.g. when embedded in a commit).
   */
  static fromBytes(bytes: Uint8Array): { tree: Tree; bytesRead: number } {
    if (bytes.byteLength < 4) {
      throw new Error(
        `Tree bytes too short (${bytes.byteLength} bytes), expected at least 4 for the entry count`,
      )
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const count = view.getUint32(0)
    const files = new Map<string, BlobHash>()
    let pos = 4
    for (let i = 0; i < count; i++) {
      if (pos + 4 > bytes.byteLength) {
        throw new Error(
          `Tree bytes truncated: entry ${i} of ${count} requires a path length at byte ${pos}, but the buffer is only ${bytes.byteLength} bytes`,
        )
      }
      const pathLen = view.getUint32(pos)
      pos += 4
      if (pos + pathLen + 32 > bytes.byteLength) {
        throw new Error(
          `Tree bytes truncated: entry ${i} of ${count} requires ${pathLen} path bytes plus a 32-byte hash starting at byte ${pos}, but only ${bytes.byteLength - pos} bytes remain`,
        )
      }
      const path = new TextDecoder().decode(bytes.subarray(pos, pos + pathLen))
      pos += pathLen
      files.set(path, Sha256Hash.create(bytes.slice(pos, pos + 32)) as BlobHash)
      pos += 32
    }
    return { tree: new Tree(files), bytesRead: pos }
  }
}
