import { describe, expect, test } from 'vitest'
import { ChangeSet } from './ChangeSet'
import type { BlobHash } from './Commit'
import { Sha256Hash } from './Sha256Hash'

const asBlob = async (s: string): Promise<BlobHash> =>
  (await Sha256Hash.fromString(s)) as BlobHash

describe('ChangeSet', () => {
  test('is a Map of paths to file contents or blob hashes', async () => {
    const blob = await asBlob('x')
    const changes = new ChangeSet()
    changes.set('a', 'content')
    changes.set('b', blob)

    expect(changes).toBeInstanceOf(Map)
    expect(changes.size).toBe(2)
    expect(changes.get('a')).toBe('content')
    expect(changes.get('b')).toBe(blob)
  })

  test('starts empty when constructed without entries', () => {
    expect(new ChangeSet().size).toBe(0)
  })

  test('constructs from a list of entries', async () => {
    const blob = await asBlob('x')
    const changes = new ChangeSet([['b', blob]])

    expect(changes.size).toBe(1)
    expect(changes.get('b')).toBe(blob)
  })

  test('can store file content and blob hashes side by side', async () => {
    const blob = await asBlob('x')
    const changes = new ChangeSet()
    changes.set('dirty.ts', 'const x = 1')
    changes.set('clean.ts', blob)

    expect(changes.get('dirty.ts')).toBe('const x = 1')
    expect(changes.get('clean.ts')).toBe(blob)
  })
})

describe('ChangeSet.fromString', () => {
  test('stores the string at the empty root path', () => {
    const changes = new ChangeSet().fromString('const x = 1')

    expect(changes.size).toBe(1)
    expect(changes.get('')).toBe('const x = 1')
  })

  test('returns a fresh ChangeSet and leaves the receiver untouched', () => {
    const original = new ChangeSet(new Map([['a', 'keep']]))
    const changes = original.fromString('const x = 1')

    expect(changes).toBeInstanceOf(ChangeSet)
    expect(changes).not.toBe(original)
    expect(changes.get('')).toBe('const x = 1')
    expect(original.size).toBe(1)
    expect(original.get('a')).toBe('keep')
    expect(original.get('')).toBeUndefined()
  })
})

describe('ChangeSet.toTree', () => {
  test('hashes string contents to blob hashes at the same paths', async () => {
    const changes = new ChangeSet(new Map([['a.ts', 'const x = 1']]))
    const tree = await changes.toTree()
    const expected = await asBlob('const x = 1')

    expect(tree.size).toBe(1)
    expect(tree.get('a.ts')?.compare(expected)).toBe(true)
    expect(tree.get('a.ts')?.toHex()).toBe(expected.toHex())
  })

  test('keeps existing blob hashes unchanged', async () => {
    const blob = await asBlob('const y = 2')
    const changes = new ChangeSet(new Map([['b.ts', blob]]))
    const tree = await changes.toTree()

    expect(tree.size).toBe(1)
    expect(tree.get('b.ts')).toBe(blob)
  })

  test('supports a mix of string contents and blob hashes', async () => {
    const blob = await asBlob('const y = 2')
    const changes = new ChangeSet()
    changes.set('a.ts', 'const x = 1')
    changes.set('b.ts', blob)
    const tree = await changes.toTree()

    expect(tree.size).toBe(2)
    expect(tree.get('a.ts')?.toHex()).toBe(
      (await asBlob('const x = 1')).toHex(),
    )
    expect(tree.get('b.ts')).toBe(blob)
  })

  test('converts an empty ChangeSet to an empty Tree', async () => {
    const tree = await new ChangeSet().toTree()

    expect(tree.size).toBe(0)
  })

  test('is deterministic: same contents produce an equal tree', async () => {
    const changes = new ChangeSet(new Map([['a.ts', 'const x = 1']]))
    const t1 = await changes.toTree()
    const t2 = await changes.toTree()

    expect(t1.compare(t2)).toBe(true)
    expect(t1.toBytes()).toEqual(t2.toBytes())
  })

  test('the string root path maps to the blob hash of its contents', async () => {
    const tree = await new ChangeSet().fromString('const x = 1').toTree()

    expect(tree.size).toBe(1)
    expect(tree.get('')?.compare(await asBlob('const x = 1'))).toBe(true)
  })
})

describe('ChangeSet.dirty', () => {
  test('returns [path, hash, data] for each string entry', async () => {
    const changes = new ChangeSet(new Map([['a.ts', 'const x = 1']]))
    const dirty = await changes.dirty()

    expect(dirty).toHaveLength(1)
    const [path, hash, data] = dirty[0]!
    expect(path).toBe('a.ts')
    expect(data).toBe('const x = 1')
    expect(hash.compare(await asBlob('const x = 1'))).toBe(true)
  })

  test('excludes entries that already hold a blob hash', async () => {
    const blob = await asBlob('const y = 2')
    const changes = new ChangeSet()
    changes.set('a.ts', 'const x = 1')
    changes.set('b.ts', blob)

    expect(await changes.dirty()).toEqual([
      ['a.ts', await asBlob('const x = 1'), 'const x = 1'],
    ])
  })

  test('returns an empty array for an empty ChangeSet', async () => {
    expect(await new ChangeSet().dirty()).toEqual([])
  })

  test('returns an empty array when all entries are blob hashes', async () => {
    const blob = await asBlob('const y = 2')
    const changes = new ChangeSet(new Map([['b.ts', blob]]))

    expect(await changes.dirty()).toEqual([])
  })

  test('preserves insertion order of dirty entries', async () => {
    const changes = new ChangeSet(
      new Map([
        ['first.ts', 'a'],
        ['second.ts', 'b'],
        ['third.ts', 'c'],
      ]),
    )

    expect((await changes.dirty()).map(([path]) => path)).toEqual([
      'first.ts',
      'second.ts',
      'third.ts',
    ])
  })

  test('recomputes the hash of the stored data', async () => {
    const changes = new ChangeSet(new Map([['a.ts', 'const x = 1']]))
    const expected = await Sha256Hash.fromString('const x = 1')

    const [, hash] = (await changes.dirty())[0]!
    expect(hash.toHex()).toBe(expected.toHex())
  })
})
