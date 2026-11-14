import { describe, expect, test } from 'vitest'
import type { BlobHash } from './Commit'
import { Sha256Hash } from './Sha256Hash'
import { Tree } from './Tree'

const asBlob = async (s: string): Promise<BlobHash> =>
  (await Sha256Hash.fromString(s)) as BlobHash

const treeHash = async (tree: Tree): Promise<string> =>
  (await Sha256Hash.fromBytes(tree.toBytes())).toHex()

describe('Tree', () => {
  test('is deterministic regardless of insertion order', async () => {
    const a = await asBlob('a')
    const b = await asBlob('b')
    const t1 = new Tree(
      new Map([
        ['b', b],
        ['a', a],
      ]),
    )
    const t2 = new Tree(
      new Map([
        ['a', a],
        ['b', b],
      ]),
    )
    expect(await treeHash(t1)).toBe(await treeHash(t2))
  })

  test('matches the canonical encoding of a single entry', () => {
    const zero = Sha256Hash.fromHex('0'.repeat(64)) as BlobHash
    const tree = new Tree(new Map([['a', zero]]))
    // [count=1 (u32be)][pathLen=1 (u32be)]["a"][hash (32 zero bytes)]
    const canonical = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 0x61, ...zero])
    expect(tree.toBytes()).toEqual(canonical)
  })

  test('serializes an empty tree to the header-only encoding', () => {
    // [count=0 (u32be)]
    const header = new Uint8Array([0, 0, 0, 0])
    expect(new Tree(new Map()).toBytes()).toEqual(header)
  })

  test('different content produces different hashes', async () => {
    const x = await asBlob('x')
    const y = await asBlob('y')
    const t1 = new Tree(new Map([['a/b', x]]))
    const t2 = new Tree(new Map([['a/b', y]]))
    expect(await treeHash(t1)).not.toBe(await treeHash(t2))
  })

  test('different paths produce different hashes', async () => {
    const x = await asBlob('x')
    const t1 = new Tree(new Map([['a', x]]))
    const t2 = new Tree(new Map([['a/b', x]]))
    expect(await treeHash(t1)).not.toBe(await treeHash(t2))
  })

  test('toJson returns full paths mapped to hex hashes', async () => {
    const x = await asBlob('x')
    const tree = new Tree(new Map([['examples/c/d', x]]))
    expect(tree.toJson()).toEqual({ 'examples/c/d': x.toHex() })
  })

  test('toBytes yields the same bytes regardless of insertion order', async () => {
    const a = await asBlob('a')
    const b = await asBlob('b')
    const t1 = new Tree(
      new Map([
        ['b', b],
        ['a', a],
      ]),
    )
    const t2 = new Tree(
      new Map([
        ['a', a],
        ['b', b],
      ]),
    )
    expect(t1.toBytes()).toEqual(t2.toBytes())
  })
})

describe('Tree.fromBlob', () => {
  test('stores the blob at the empty root path', async () => {
    const blob = await asBlob('x')
    const tree = Tree.fromBlob(blob)

    expect(tree.size).toBe(1)
    expect(tree.get('')).toBe(blob)
  })

  test('returns a fresh tree on each call', async () => {
    const blob = await asBlob('x')
    expect(Tree.fromBlob(blob)).not.toBe(Tree.fromBlob(blob))
  })

  test('serializes to the canonical single-entry encoding with an empty path', async () => {
    const blob = await asBlob('x')
    // [count=1 (u32be)][pathLen=0 (u32be)][hash (32 bytes)]
    const canonical = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0, ...blob])
    expect(Tree.fromBlob(blob).toBytes()).toEqual(canonical)
  })

  test('round-trips a single-blob tree through fromBytes', async () => {
    const blob = await asBlob('x')
    const tree = Tree.fromBlob(blob)

    const parsed = Tree.fromBytes(tree.toBytes())

    expect(parsed.bytesRead).toBe(tree.toBytes().byteLength)
    expect(parsed.tree.toBytes()).toEqual(tree.toBytes())
    expect(parsed.tree.toJson()).toEqual(tree.toJson())
  })

  test('toJson maps the empty root path to the hex hash', async () => {
    const blob = await asBlob('x')
    expect(Tree.fromBlob(blob).toJson()).toEqual({ '': blob.toHex() })
  })

  test('hashes deterministically like the equivalent map', async () => {
    const blob = await asBlob('x')
    const viaFromBlob = Tree.fromBlob(blob)
    const viaMap = new Tree(new Map([['', blob]]))
    expect(await treeHash(viaFromBlob)).toBe(await treeHash(viaMap))
  })

  test('an empty root path hashes differently from a named path', async () => {
    const blob = await asBlob('x')
    const root = Tree.fromBlob(blob)
    const named = new Tree(new Map([['x', blob]]))
    expect(await treeHash(root)).not.toBe(await treeHash(named))
  })
})

describe('Tree.fromBytes', () => {
  test('round-trips a tree with multiple entries', async () => {
    const a = await asBlob('a')
    const b = await asBlob('b')
    const tree = new Tree(
      new Map([
        ['b', b],
        ['a', a],
      ]),
    )

    const parsed = Tree.fromBytes(tree.toBytes())

    expect(parsed.bytesRead).toBe(tree.toBytes().byteLength)
    expect(parsed.tree.toBytes()).toEqual(tree.toBytes())
    expect(parsed.tree.toJson()).toEqual(tree.toJson())
  })

  test('parses an empty tree', () => {
    const parsed = Tree.fromBytes(new Tree(new Map()).toBytes())
    expect(parsed.bytesRead).toBe(4) // u32be count
    expect(parsed.tree.size).toBe(0)
  })

  test('bytesRead points past the tree when embedded in a larger buffer', async () => {
    const blob = await asBlob('x')
    const tree = new Tree(new Map([['a', blob]]))
    const embedded = new Uint8Array([...tree.toBytes(), 1, 2, 3])

    const parsed = Tree.fromBytes(embedded)

    expect(parsed.bytesRead).toBe(tree.toBytes().byteLength)
    expect(parsed.tree.toBytes()).toEqual(tree.toBytes())
  })

  test('throws when the buffer is too short for the entry count', () => {
    expect(() => Tree.fromBytes(new Uint8Array([0, 0, 0]))).toThrow(
      /Tree bytes too short/,
    )
    expect(() => Tree.fromBytes(new Uint8Array())).toThrow(
      /Tree bytes too short/,
    )
  })

  test('throws when an entry is missing its path length', () => {
    // count=1, but no path length field follows
    expect(() => Tree.fromBytes(new Uint8Array([0, 0, 0, 1]))).toThrow(
      /entry 0 of 1 requires a path length at byte 4/,
    )
  })

  test('throws when a path overruns the buffer', async () => {
    const blob = await asBlob('x')
    // count=1, pathLen=10, but only the 32 hash bytes follow
    const truncated = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 10, ...blob])
    expect(() => Tree.fromBytes(truncated)).toThrow(
      /entry 0 of 1 requires 10 path bytes/,
    )
  })

  test('throws when a hash overruns the buffer', async () => {
    const blob = await asBlob('x')
    // count=1, pathLen=1, "a", then only 20 of 32 hash bytes
    const truncated = new Uint8Array([
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      1,
      0x61,
      ...blob.slice(0, 20),
    ])
    expect(() => Tree.fromBytes(truncated)).toThrow(
      /Tree bytes truncated: entry 0 of 1 requires 1 path bytes plus a 32-byte hash starting at byte 8, but only 21 bytes remain/,
    )
  })
})
