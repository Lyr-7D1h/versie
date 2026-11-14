import { describe, expect, test } from 'vitest'
import { BlobHash, Commit, CommitHash, CommitMetadataInterface } from './Commit'
import { Sha256Hash } from './Sha256Hash'
import { JsonValue } from './Storage'
import { Tree } from './Tree'

const makeBlob = async (s: string): Promise<BlobHash> =>
  (await Sha256Hash.fromString(s)) as BlobHash

const makeParent = async (s: string): Promise<CommitHash> =>
  (await Sha256Hash.fromString(s)) as CommitHash

const date = new Date('2024-01-01T00:00:00.000Z')

class SimpleMeta implements CommitMetadataInterface<{ label: string }> {
  constructor(readonly label: string) {}
  toBytes() {
    return new TextEncoder().encode(this.label)
  }
  fromBytes(bytes: Uint8Array) {
    return new SimpleMeta(new TextDecoder().decode(bytes))
  }
  toJson() {
    return { label: this.label }
  }
  compare(other: this) {
    return this.label === other.label
  }
}

class NestedMeta implements CommitMetadataInterface {
  constructor(readonly data: JsonValue) {}
  toBytes() {
    return new TextEncoder().encode(JSON.stringify(this.data))
  }
  fromBytes(bytes: Uint8Array) {
    return new NestedMeta(
      JSON.parse(new TextDecoder().decode(bytes)) as JsonValue,
    )
  }
  toJson(): JsonValue {
    return this.data
  }
  compare(other: this) {
    return JSON.stringify(this.data) === JSON.stringify(other.data)
  }
}

class ByteMeta implements CommitMetadataInterface<{ label: string }> {
  constructor(readonly label: string) {}
  toJson() {
    return { label: this.label }
  }
  toBytes() {
    return new TextEncoder().encode(this.label)
  }
  fromBytes(bytes: Uint8Array) {
    return new ByteMeta(new TextDecoder().decode(bytes))
  }
  compare(other: this) {
    return this.label === other.label
  }
}

const makeCommit = (
  data: BlobHash | Tree,
  meta?: CommitMetadataInterface,
  parent?: CommitHash,
  createdOn: Date = date,
) => new Commit(createdOn, meta, asTree(data), parent)

/** Commits store their data as a `Tree`; wrap raw blobs at the root path */
const asTree = (data: BlobHash | Tree): Tree =>
  data instanceof Tree ? data : Tree.fromBlob(data)

/** SHA-256 hash of a commit's serialized bytes */
const hashOf = (
  data: BlobHash | Tree,
  meta?: CommitMetadataInterface,
  parent?: CommitHash,
  createdOn: Date = date,
): Promise<CommitHash> => makeCommit(data, meta, parent, createdOn).hash()

describe('Commit.hash', () => {
  test('is deterministic: same inputs produce the same hash', async () => {
    const blob = await makeBlob('blob-a')
    const h1 = await hashOf(blob)
    const h2 = await hashOf(blob)
    expect(h1.toHex()).toBe(h2.toHex())
  })

  test('different blob produces different hash', async () => {
    const blobA = await makeBlob('blob-a')
    const blobB = await makeBlob('blob-b')
    const h1 = await hashOf(blobA)
    const h2 = await hashOf(blobB)
    expect(h1.toHex()).not.toBe(h2.toHex())
  })

  test('different timestamp produces different hash', async () => {
    const blob = await makeBlob('blob-a')
    const h1 = await hashOf(
      blob,
      undefined,
      undefined,
      new Date('2024-01-01T00:00:00.000Z'),
    )
    const h2 = await hashOf(
      blob,
      undefined,
      undefined,
      new Date('2024-01-02T00:00:00.000Z'),
    )
    expect(h1.toHex()).not.toBe(h2.toHex())
  })

  test('with parent vs without parent produces different hash', async () => {
    const blob = await makeBlob('blob-a')
    const parent = await makeParent('parent-a')
    const h1 = await hashOf(blob)
    const h2 = await hashOf(blob, undefined, parent)
    expect(h1.toHex()).not.toBe(h2.toHex())
  })

  test('different parent produces different hash', async () => {
    const blob = await makeBlob('blob-a')
    const parentA = await makeParent('parent-a')
    const parentB = await makeParent('parent-b')
    const h1 = await hashOf(blob, undefined, parentA)
    const h2 = await hashOf(blob, undefined, parentB)
    expect(h1.toHex()).not.toBe(h2.toHex())
  })

  test('with metadata vs without metadata produces different hash', async () => {
    const blob = await makeBlob('blob-a')
    const h1 = await hashOf(blob)
    const h2 = await hashOf(blob, new SimpleMeta('foo'))
    expect(h1.toHex()).not.toBe(h2.toHex())
  })

  test('different metadata values produce different hashes', async () => {
    const blob = await makeBlob('blob-a')
    const h1 = await hashOf(blob, new SimpleMeta('foo'))
    const h2 = await hashOf(blob, new SimpleMeta('bar'))
    expect(h1.toHex()).not.toBe(h2.toHex())
  })

  test('same metadata produces same hash', async () => {
    const blob = await makeBlob('blob-a')
    const h1 = await hashOf(blob, new SimpleMeta('foo'))
    const h2 = await hashOf(blob, new SimpleMeta('foo'))
    expect(h1.toHex()).toBe(h2.toHex())
  })

  test('nested metadata object is hashed correctly and consistently', async () => {
    const blob = await makeBlob('blob-a')
    const meta = new NestedMeta({ a: 1, b: [true, null, 'x'] })
    const h1 = await hashOf(blob, meta)
    const h2 = await hashOf(blob, meta)
    expect(h1.toHex()).toBe(h2.toHex())
  })

  test('all fields combined: full hash is consistent', async () => {
    const blob = await makeBlob('blob-a')
    const parent = await makeParent('parent-a')
    const meta = new SimpleMeta('versie')
    const h1 = await hashOf(blob, meta, parent)
    const h2 = await hashOf(blob, meta, parent)
    expect(h1.toHex()).toBe(h2.toHex())
  })

  test('result is a valid 32-byte SHA-256 hash (64 hex chars)', async () => {
    const blob = await makeBlob('blob-a')
    const h = await hashOf(blob)
    expect(h.toHex()).toHaveLength(64)
    expect(h.byteLength).toBe(32)
  })
})

describe('Commit constructor', () => {
  test('hash hashes the serialized bytes', async () => {
    const blob = await makeBlob('blob-a')
    const parent = await makeParent('parent-a')
    const meta = new SimpleMeta('test')
    const commit = makeCommit(blob, meta, parent)
    const expected = await Sha256Hash.fromBytes(commit.toBytes())
    expect((await commit.hash()).toHex()).toBe(expected.toHex())
  })

  test('commit stores all fields correctly', async () => {
    const blob = await makeBlob('blob-a')
    const parent = await makeParent('parent-a')
    const meta = new SimpleMeta('test')
    const commit = makeCommit(blob, meta, parent)
    expect(commit.tree.get('')?.toHex()).toBe(blob.toHex())
    expect(commit.parent!.toHex()).toBe(parent.toHex())
    expect(commit.createdOn).toEqual(date)
    expect(commit.metadata).toBe(meta)
  })

  test('root commit (no parent) has no parent field', async () => {
    const blob = await makeBlob('blob-a')
    const commit = makeCommit(blob)
    expect(commit.parent).toBeUndefined()
  })
})

describe('Commit.toBytes', () => {
  test('root blob commit serializes a minimal envelope', async () => {
    const blob = await makeBlob('blob-a')
    const tree = Tree.fromBlob(blob)
    const bytes = makeCommit(tree).toBytes()

    expect(bytes.byteLength).toBe(1 + 8 + tree.toBytes().byteLength)
    expect(bytes[0]).toBe(0) // version 0, no flags
    expect(new DataView(bytes.buffer).getFloat64(1)).toBe(date.getTime())
    expect(bytes.slice(9)).toEqual(tree.toBytes())
  })

  test('header flags parent bit and appends parent hash', async () => {
    const blob = await makeBlob('blob-a')
    const parent = await makeParent('parent-a')
    const tree = Tree.fromBlob(blob)
    const bytes = makeCommit(tree, undefined, parent).toBytes()

    const treeBytes = tree.toBytes()
    expect(bytes.byteLength).toBe(1 + 8 + 32 + treeBytes.byteLength)
    expect(bytes[0]! & 0b10).toBe(0b10) // bit 1: parent present
    expect(bytes.slice(9, 41)).toEqual(new Uint8Array(parent))
    expect(bytes.slice(41)).toEqual(treeBytes)
  })

  test('header flags metadata bit and appends metadata bytes', async () => {
    const blob = await makeBlob('blob-a')
    const meta = new ByteMeta('label')
    const tree = Tree.fromBlob(blob)
    const bytes = makeCommit(tree, meta).toBytes()

    const treeBytes = tree.toBytes()
    expect(bytes.byteLength).toBe(
      1 + 8 + treeBytes.byteLength + meta.toBytes().byteLength,
    )
    expect(bytes[0]! & 0b1).toBe(0b1) // bit 0: metadata present
    expect(bytes.slice(9 + treeBytes.byteLength)).toEqual(meta.toBytes())
  })

  test('tree data is serialized as self-describing tree bytes', async () => {
    const blob = await makeBlob('x')
    const tree = new Tree(new Map([['a', blob]]))
    const bytes = makeCommit(tree).toBytes()

    const treeBytes = tree.toBytes()
    expect(bytes.byteLength).toBe(1 + 8 + treeBytes.byteLength)
    expect(bytes[0]).toBe(0) // version 0, no flags
    expect(bytes.slice(9)).toEqual(treeBytes)
  })
})

describe('Commit.fromBytes', () => {
  test('round-trips a root blob commit', async () => {
    const blob = await makeBlob('blob-a')
    const commit = makeCommit(blob)

    const parsed = Commit.fromBytes(commit.toBytes())

    expect((await parsed.hash()).toHex()).toBe(
      (await Sha256Hash.fromBytes(commit.toBytes())).toHex(),
    )
    expect(parsed.createdOn).toEqual(date)
    expect(parsed.parent).toBeUndefined()
    expect(parsed.tree.get('')?.toHex()).toBe(blob.toHex())
    expect(parsed.metadata).toBeUndefined()
    expect(parsed.toBytes()).toEqual(commit.toBytes())
  })

  test('round-trips a commit with parent and blob', async () => {
    const blob = await makeBlob('blob-a')
    const parent = await makeParent('parent-a')
    const commit = makeCommit(blob, undefined, parent)

    const parsed = Commit.fromBytes(commit.toBytes())

    expect((await parsed.hash()).toHex()).toBe(
      (await Sha256Hash.fromBytes(commit.toBytes())).toHex(),
    )
    expect(parsed.parent!.toHex()).toBe(parent.toHex())
    expect(parsed.tree.get('')?.toHex()).toBe(blob.toHex())
  })

  test('round-trips metadata via the factory', async () => {
    const blob = await makeBlob('blob-a')
    const commit = makeCommit(blob, new ByteMeta('label'))

    const parsed = Commit.fromBytes(
      commit.toBytes(),
      (bytes) => new ByteMeta(new TextDecoder().decode(bytes)),
    )

    expect(parsed.metadata).toBeInstanceOf(ByteMeta)
    expect(parsed.metadata!.label).toBe('label')
    expect(parsed.toBytes()).toEqual(commit.toBytes())
  })

  test('round-trips a tree commit with metadata and parent', async () => {
    const blob = await makeBlob('x')
    const parent = await makeParent('parent-a')
    const tree = new Tree(new Map([['a', blob]]))
    const commit = makeCommit(tree, new ByteMeta('label'), parent)

    const parsed = Commit.fromBytes(
      commit.toBytes(),
      (bytes) => new ByteMeta(new TextDecoder().decode(bytes)),
    )

    expect((await parsed.hash()).toHex()).toBe(
      (await Sha256Hash.fromBytes(commit.toBytes())).toHex(),
    )
    expect(parsed.tree.toBytes()).toEqual(tree.toBytes())
    expect(parsed.parent!.toHex()).toBe(parent.toHex())
    expect(parsed.metadata!.label).toBe('label')
    expect(parsed.toBytes()).toEqual(commit.toBytes())
  })

  test('throws when metadata is present but no factory is provided', async () => {
    const blob = await makeBlob('blob-a')
    const commit = makeCommit(blob, new ByteMeta('label'))

    expect(() => Commit.fromBytes(commit.toBytes())).toThrow(
      'metadataFromBytes factory is required',
    )
  })

  test('throws on unsupported version', async () => {
    const blob = await makeBlob('blob-a')
    const bytes = makeCommit(blob).toBytes()
    bytes[0] = (0x1 << 4) | (bytes[0]! & 0x0f) // version 1

    expect(() => Commit.fromBytes(bytes)).toThrow(
      'Unsupported commit version 1',
    )
  })
})
