import { IDBFactory } from 'fake-indexeddb'
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test } from 'vitest'
import { Bookmark } from './Bookmark'
import { ChangeSet } from './ChangeSet'
import type { BlobHash } from './Commit'
import { Commit } from './Commit'
import {
  BLOB_STORE,
  BOOKMARKS_STORE,
  COMMITS_STORE,
  IndexDBStorage,
} from './IndexDBStorage'
import { Sha256Hash } from './Sha256Hash'
import { Tree } from './Tree'

function freshIDB() {
  globalThis.indexedDB = new IDBFactory()
}

beforeEach(() => {
  freshIDB()
})

const parseMetadata = (_: undefined) => undefined

async function createFilledStorage() {
  const result = await IndexDBStorage.create<undefined>({ parseMetadata })
  if (!result.ok) throw result.error
  const { indexdb: storage } = result.value

  const source = 'console.log("hello")'
  const blobHash = (await Sha256Hash.fromString(source)) as BlobHash
  const createdOn = new Date(1_700_000_000_000)
  const commit = new Commit(createdOn, undefined, Tree.fromBlob(blobHash))
  const bookmarkResult = Bookmark.create('main', await commit.hash(), createdOn)
  if (!bookmarkResult.ok) throw bookmarkResult.error
  const bookmark = bookmarkResult.value

  await storage.setCommit(commit, new ChangeSet().fromString(source))
  await storage.setBookmark(bookmark)

  return { storage, commit, source, bookmark }
}

describe('IndexDBStorage commit and retrieve', () => {
  test('setCommit stores commit metadata retrievable by hash', async () => {
    const result = await IndexDBStorage.create<undefined>({ parseMetadata })
    if (!result.ok) throw result.error
    const { indexdb: storage } = result.value

    const source = 'console.log("hello")'
    const blobHash = (await Sha256Hash.fromString(source)) as BlobHash
    const createdOn = new Date(1_700_000_000_000)
    const commit = new Commit(createdOn, undefined, Tree.fromBlob(blobHash))

    await storage.setCommit(commit, new ChangeSet().fromString(source))

    const retrieved = await storage.getCommit(await commit.hash())
    expect(retrieved).not.toBeNull()
    expect(retrieved!.tree.get('')?.toHex()).toBe(blobHash.toHex())
  })

  test('setCommit stores blob data retrievable by blob hash', async () => {
    const result = await IndexDBStorage.create<undefined>({ parseMetadata })
    if (!result.ok) throw result.error
    const { indexdb: storage } = result.value

    const source = 'console.log("hello")'
    const blobHash = (await Sha256Hash.fromString(source)) as BlobHash
    const createdOn = new Date(1_700_000_000_000)
    const commit = new Commit(createdOn, undefined, Tree.fromBlob(blobHash))

    await storage.setCommit(commit, new ChangeSet().fromString(source))

    const retrieved = await storage.getCommitData(commit.tree)
    expect(retrieved.get('')).toBe(source)
  })

  test('getCommit returns null for unknown hash', async () => {
    const result = await IndexDBStorage.create<undefined>({ parseMetadata })
    if (!result.ok) throw result.error
    const { indexdb: storage } = result.value

    const unknownHash = (await Sha256Hash.fromString('nonexistent')) as BlobHash
    expect(
      await storage.getCommit(
        unknownHash as unknown as import('./Commit').CommitHash,
      ),
    ).toBeNull()
  })

  test('getCommitData returns null for unknown blob hash', async () => {
    const result = await IndexDBStorage.create<undefined>({ parseMetadata })
    if (!result.ok) throw result.error
    const { indexdb: storage } = result.value

    const unknownHash = (await Sha256Hash.fromString('nonexistent')) as BlobHash
    const retrieved = await storage.getCommitData(Tree.fromBlob(unknownHash))
    expect(retrieved.get('')).toBeNull()
  })
})

describe('IndexDBStorage create', () => {
  test('throws when opening a database still on version 1', async () => {
    // Simulate a database created by the previous (v1) schema
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('versie', 1)
      req.onupgradeneeded = () => {
        req.result.createObjectStore(BLOB_STORE)
        req.result.createObjectStore(COMMITS_STORE)
        req.result.createObjectStore(BOOKMARKS_STORE)
      }
      req.onsuccess = () => {
        req.result.close()
        resolve()
      }
      req.onerror = () => {
        reject(new Error(req.error?.message ?? 'failed to open test database'))
      }
    })

    const result = await IndexDBStorage.create<undefined>({ parseMetadata })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('Expected create to fail')
    expect(result.error.type).toBe('indexdb-upgrade-error')
    expect(result.error.message).toContain(
      'version 2 is the only valid version',
    )
  })
})

describe('IndexDBStorage export', () => {
  test('exported object has the correct shape and counts', async () => {
    const { storage } = await createFilledStorage()
    const exported = await storage.export()

    expect(exported.version).toBe(2)
    expect(exported.commits).toHaveLength(1)
    expect(exported.blobs).toHaveLength(1)
    expect(exported.bookmarks).toHaveLength(1)
  })

  test('exported commit key is a base64 string without padding', async () => {
    const { storage, commit } = await createFilledStorage()
    const exported = await storage.export()

    const commitEntry = exported.commits![0]!
    expect(typeof commitEntry.key).toBe('string')
    // Should not have '=' padding
    expect(commitEntry.key).not.toContain('=')
    // Should round-trip to the original hash
    const roundTripped = Sha256Hash.fromBase64(commitEntry.key, true)
    expect(roundTripped).toEqual(await commit.hash())
  })

  test('exported blob value is a base64-encoded string', async () => {
    const { storage } = await createFilledStorage()
    const exported = await storage.export()

    const blobEntry = exported.blobs![0]!
    expect(typeof blobEntry.value).toBe('string')
    // Should be valid base64
    expect(() => atob(blobEntry.value as string)).not.toThrow()
  })

  test('exported bookmark key is the bookmark name', async () => {
    const { storage, bookmark } = await createFilledStorage()
    const exported = await storage.export()

    const bookmarkEntry = exported.bookmarks![0]!
    expect(bookmarkEntry.key).toBe(bookmark.name)
  })
})

describe('IndexDBStorage import', () => {
  test('throws on version mismatch', async () => {
    const result = await IndexDBStorage.create<undefined>({ parseMetadata })
    if (!result.ok) throw result.error
    const { indexdb: storage } = result.value

    await expect(
      storage.import({
        version: 999,
        commits: [],
        blobs: [],
        bookmarks: [],
      }),
    ).rejects.toThrow('Import version mismatch')
  })

  test('imported commits are retrievable', async () => {
    const {
      storage,
      commit,
      source: originalSource,
    } = await createFilledStorage()
    const exported = await storage.export()

    freshIDB()
    const result = await IndexDBStorage.create<undefined>({ parseMetadata })
    if (!result.ok) throw result.error
    const { indexdb: target } = result.value

    await target.import(exported)

    const retrievedCommit = await target.getCommit(await commit.hash())
    expect(retrievedCommit).not.toBeNull()
    expect(retrievedCommit!.tree.get('')?.toHex()).toBe(
      commit.tree.get('')?.toHex(),
    )

    const retrievedData = await target.getCommitData(commit.tree)
    expect(retrievedData.get('')).toBe(originalSource)
  })

  test('imported bookmarks are retrievable', async () => {
    const { storage: source, bookmark } = await createFilledStorage()
    const exported = await source.export()

    freshIDB()
    const result = await IndexDBStorage.create<undefined>({ parseMetadata })
    if (!result.ok) throw result.error
    const { indexdb: target } = result.value

    await target.import(exported)

    const retrievedBookmark = await target.getBookmark(bookmark.name)
    expect(retrievedBookmark).not.toBeNull()
    expect(retrievedBookmark).toMatchObject({ name: bookmark.name })
  })

  test('importing twice does not duplicate entries', async () => {
    const { storage: source, commit } = await createFilledStorage()
    const exported = await source.export()

    freshIDB()
    const result = await IndexDBStorage.create<undefined>({ parseMetadata })
    if (!result.ok) throw result.error
    const { indexdb: target } = result.value

    await target.import(exported)
    await target.import(exported)

    expect(await target.getAllCommits()).toHaveLength(1)
    expect((await target.getCommitData(commit.tree)).get('')).not.toBeNull()
    expect(await target.getAllBookmarks()).toHaveLength(1)
  })
})

describe('IndexDBStorage round-trip', () => {
  test('all data survives an export → import cycle', async () => {
    const {
      storage: source,
      commit,
      source: originalSource,
      bookmark,
    } = await createFilledStorage()
    const exported = await source.export()

    freshIDB()
    const result = await IndexDBStorage.create<undefined>({ parseMetadata })
    if (!result.ok) throw result.error
    const { indexdb: target } = result.value

    await target.import(exported)

    const allCommits = await target.getAllCommits()
    expect(allCommits).toHaveLength(1)

    const blobData = await target.getCommitData(commit.tree)
    expect(blobData.get('')).toBe(originalSource)

    const allBookmarks = await target.getAllBookmarks()
    expect(allBookmarks).toHaveLength(1)
    expect(allBookmarks[0]).toMatchObject({
      name: bookmark.name,
      commit: (await commit.hash()).toHex(),
    })
  })
})
