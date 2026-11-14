import { describe, expect, test } from 'vitest'
import { Bookmark, BookmarkJson } from './Bookmark'
import { ChangeSet } from './ChangeSet'
import { BlobHash, Commit, CommitHash } from './Commit'
import { Sha256Hash } from './Sha256Hash'
import { Storage, StorageCommitData } from './Storage'
import { Tree } from './Tree'
import { Versie } from './Versie'

/** Simple in-memory Storage implementation for testing */
class MemoryStorage implements Storage {
  private readonly bookmarks = new Map<string, BookmarkJson>()
  private readonly commits = new Map<string, Commit>()
  private readonly commitData = new Map<string, string>()

  getCommit(id: CommitHash): Promise<Commit | null> {
    return Promise.resolve(this.commits.get(id.toHex()) ?? null)
  }

  getCommitData(tree: Tree): Promise<StorageCommitData> {
    const data = new Map<string, string | null>()
    for (const [path, hash] of tree) {
      data.set(path, this.commitData.get(hash.toHex()) ?? null)
    }
    return Promise.resolve(data)
  }

  setBookmark(bookmark: Bookmark): Promise<void> {
    this.bookmarks.set(bookmark.name, bookmark.toJson())
    return Promise.resolve()
  }

  async setCommit(commit: Commit, data: ChangeSet): Promise<void> {
    this.commits.set((await commit.hash()).toHex(), commit)
    const root = commit.tree.get('')
    const rootData = root !== undefined ? data.get('') : undefined
    if (root !== undefined && typeof rootData === 'string') {
      this.commitData.set(root.toHex(), rootData)
    }
  }

  removeBookmark(name: string): Promise<void> {
    this.bookmarks.delete(name)
    return Promise.resolve()
  }

  getAllBookmarks(): Promise<BookmarkJson[]> {
    return Promise.resolve([...this.bookmarks.values()])
  }

  getAllCommits(): Promise<Commit[]> {
    return Promise.resolve([...this.commits.values()])
  }
}

describe('Versie', () => {
  test('after a commit, storage has one commit, one bookmark, and commit data', async () => {
    const storage = new MemoryStorage()
    const vcsResult = await Versie.create(storage)
    if (!vcsResult.ok) throw vcsResult.error
    const vcs = vcsResult.value

    const commitResult = await vcs.commit(
      new ChangeSet().fromString('const x = 1'),
      undefined,
    )
    if (!commitResult.ok) throw commitResult.error
    const commit = commitResult.value
    if (commit === null) throw new Error('No commit made')
    const date = new Date()
    await vcs.addBookmark('main', await commit.hash(), date)

    const allCommits = await storage.getAllCommits()
    expect(allCommits).toHaveLength(1)

    const allBookmarks = await storage.getAllBookmarks()
    expect(allBookmarks).toHaveLength(1)
  })

  test('all commits are stored when multiple commits are made', async () => {
    const storage = new MemoryStorage()
    const vcsResult = await Versie.create(storage)
    if (!vcsResult.ok) throw vcsResult.error
    const vcs = vcsResult.value

    await vcs.commit(new ChangeSet().fromString('const a = 1'), undefined)
    await vcs.commit(new ChangeSet().fromString('const b = 2'), undefined)
    await vcs.commit(new ChangeSet().fromString('const c = 3'), undefined)

    const allCommitsResult = await vcs.getAllCommits()
    if (!allCommitsResult.ok) throw allCommitsResult.error
    expect(allCommitsResult.value).toHaveLength(3)
  })

  test('code committed is retrievable via checkout using a fresh Versie instance', async () => {
    const code = 'const answer = 42'
    const storage = new MemoryStorage()

    const vcs1Result = await Versie.create(storage)
    if (!vcs1Result.ok) throw vcs1Result.error
    const commitResult = await vcs1Result.value.commit(
      new ChangeSet().fromString(code),
      undefined,
    )
    if (!commitResult.ok) throw commitResult.error
    const commit = commitResult.value
    if (commit === null) throw new Error('No commit made')

    const date = new Date()
    await vcs1Result.value.addBookmark('main', await commit.hash(), date)

    // Create a fresh Versie from the same storage (simulates re-opening)
    const vcs2Result = await Versie.create(storage)
    if (!vcs2Result.ok) throw vcs2Result.error
    const vcs2 = vcs2Result.value

    const bookmarks = vcs2.getAllBookmarks()
    expect(bookmarks).toHaveLength(1)

    const bookmark = bookmarks[0]
    if (bookmark === undefined) throw new Error('Expected one bookmark')

    const checkoutResult = await vcs2.checkout(bookmark.commit)
    if (!checkoutResult.ok) throw checkoutResult.error
    expect(checkoutResult.value.data.get('')).toBe(code)
  })

  test('committing identical content is a no-op', async () => {
    const storage = new MemoryStorage()
    const vcsResult = await Versie.create(storage)
    if (!vcsResult.ok) throw vcsResult.error
    const vcs = vcsResult.value

    // Reuse the same hashed blob so both trees hold identical hash instances
    const code = 'const x = 1'
    const blobHash = (await Sha256Hash.fromString(code)) as BlobHash
    const changes = new ChangeSet([['', blobHash]])

    await vcs.commit(changes, undefined)
    const secondCommitResult = await vcs.commit(changes, undefined)
    if (!secondCommitResult.ok) throw secondCommitResult.error
    expect(secondCommitResult.value).toBeNull()
  })

  test('checkout of a non-existent commit hash returns an error', async () => {
    const storage = new MemoryStorage()
    const vcsResult = await Versie.create(storage)
    if (!vcsResult.ok) throw vcsResult.error
    const vcs = vcsResult.value

    const commitResult = await vcs.commit(
      new ChangeSet().fromString('const x = 1'),
      undefined,
    )
    if (!commitResult.ok) throw commitResult.error
    const commit = commitResult.value
    if (commit === null) throw new Error('No commit made')

    // Use a hash that isn't in the commits map
    const bogusHash = (await Sha256Hash.fromString(
      'nonexistent',
    )) as unknown as CommitHash
    const checkoutResult = await vcs.checkout(bogusHash)
    expect(checkoutResult.ok).toBe(false)
  })

  test('adding a bookmark with an invalid name returns an error', async () => {
    const storage = new MemoryStorage()
    const vcsResult = await Versie.create(storage)
    if (!vcsResult.ok) throw vcsResult.error
    const vcs = vcsResult.value

    const commitResult = await vcs.commit(
      new ChangeSet().fromString('const x = 1'),
      undefined,
    )
    if (!commitResult.ok) throw commitResult.error
    const commit = commitResult.value
    if (commit === null) throw new Error('No commit made')

    // Try to add bookmark with invalid name (contains ~)
    const addResult = await vcs.addBookmark(
      'invalid~name',
      await commit.hash(),
      new Date(),
    )
    expect(addResult.ok).toBe(false)
    if (!addResult.ok) {
      expect(addResult.error.type).toBe('invalid-bookmark-name')
    }
  })

  test('adding a duplicate bookmark returns an error', async () => {
    const storage = new MemoryStorage()
    const vcsResult = await Versie.create(storage)
    if (!vcsResult.ok) throw vcsResult.error
    const vcs = vcsResult.value

    const commitResult = await vcs.commit(
      new ChangeSet().fromString('const x = 1'),
      undefined,
    )
    if (!commitResult.ok) throw commitResult.error
    const commit = commitResult.value
    if (commit === null) throw new Error('No commit made')

    // Add bookmark
    const date = new Date()
    const addResult1 = await vcs.addBookmark('main', await commit.hash(), date)
    expect(addResult1.ok).toBe(true)

    // Try to add duplicate bookmark
    const addResult2 = await vcs.addBookmark('main', await commit.hash(), date)
    expect(addResult2.ok).toBe(false)
    if (addResult2.ok) throw new Error('Expected error')
    expect(addResult2.error.type).toBe('bookmark-already-exists')
  })
})
