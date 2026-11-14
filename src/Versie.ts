import { AsyncResult, Result } from 'typescript-result'
import { Bookmark } from './Bookmark'
import { Bookmarks } from './Bookmarks'
import { ChangeSet } from './ChangeSet'
import { Commit, CommitHash, MetaData } from './Commit'
import { Storage, StorageCommitData } from './Storage'
import { Tree } from './Tree'
import {
  BlobNotFoundError,
  BookmarkAlreadyExistsError,
  BookmarkNotFoundError,
  CommitNotFoundError,
  DeltizingError,
  InvalidBookmarkNameError,
} from './VersieError'
import {
  ParseError,
  StorageError,
  VersieStorage,
  VersieStorageError,
} from './VersieStorage'

export type Checkout<M extends MetaData> = {
  commit: Commit<M>
  data: StorageCommitData
}

export type HistoryItem<M extends MetaData> = {
  commit: Commit<M>
  bookmarks: Bookmark[]
}

// TODO: use https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system for storage
/**
 * Version Control Software designed for web environments
 * */
export class Versie<M extends MetaData> {
  static async create<M extends MetaData>(storage: Storage<M>) {
    const vcsStorage = new VersieStorage(storage)
    const bookmarks = new Bookmarks()
    const res = await vcsStorage.getAllBookmarks()
    if (!res.ok) return res
    bookmarks.add(res.value)

    return Result.ok(new Versie<M>(vcsStorage, bookmarks))
  }

  private constructor(
    private readonly storage: VersieStorage<M>,
    private readonly _bookmarks: Bookmarks,
  ) {}

  private _headHash: CommitHash | null = null
  async headHash() {
    if (!this._head) return null
    if (this._headHash) return this._headHash
    const hash = await this._head.hash()
    this._headHash = hash
    return hash
  }

  private _head: Commit<M> | null = null
  /** Set the head commit */
  private _setHead(head: Commit<M> | null) {
    this._head = head
    this._headHash = null
  }
  get head() {
    return this._head
  }
  /** Set head to point to a commit */
  setHead(hash: CommitHash | null) {
    return Result.fromAsync(async () => {
      if (hash === null) {
        this._setHead(null)
        return Result.ok()
      }
      const res = await this.getCommit(hash)
      if (!res.ok) return res
      if (res.value === null) return Result.error(new CommitNotFoundError(hash))
      this._setHead(res.value)
      return Result.ok()
    })
  }

  /**
   * Add a bookmark
   *
   * Returns an error if the bookmark already exists or if the name is invalid
   * */
  addBookmark(
    name: string,
    commit: CommitHash,
    createdOn: Date,
  ): AsyncResult<
    Bookmark,
    VersieStorageError | BookmarkAlreadyExistsError | InvalidBookmarkNameError
  > {
    return Result.fromAsync(async () => {
      // Check if bookmark already exists
      if (this._bookmarks.getBookmark(name) !== null) {
        return Result.error(new BookmarkAlreadyExistsError(name))
      }

      // Create validated bookmark
      const bookmarkResult = Bookmark.create(name, commit, createdOn)
      if (!bookmarkResult.ok) return bookmarkResult

      const bookmark = bookmarkResult.value
      const res = await this.storage.setBookmark(bookmark)
      if (!res.ok) return res
      this._bookmarks.add(bookmark)
      return Result.ok(bookmark)
    })
  }

  async setBookmarkCommit(
    name: string,
    commit: CommitHash,
  ): Promise<
    Result<
      Bookmark,
      BookmarkNotFoundError | VersieStorageError | InvalidBookmarkNameError
    >
  > {
    const bm = this._bookmarks.getBookmark(name)
    if (bm === null) return Result.error(new BookmarkNotFoundError(name))

    const updatedResult = Bookmark.create(bm.name, commit, bm.createdOn)
    if (!updatedResult.ok) return updatedResult

    const updated = updatedResult.value
    let res = await this.storage.removeBookmark(name)
    if (!res.ok) throw res.error
    res = await this.storage.setBookmark(updated)
    if (!res.ok) throw res.error
    this._bookmarks.setCommit(name, commit)
    return Result.ok(updated)
  }

  bookmarkLookup(commit: CommitHash) {
    return this._bookmarks.bookmarkLookup(commit)
  }

  async removeBookmark(name: string) {
    const res = await this.storage.removeBookmark(name)
    if (!res.ok) return res
    return this._bookmarks.remove(name)
  }

  async renameBookmark(
    oldName: string,
    newName: string,
  ): Promise<
    Result<
      Bookmark,
      | BookmarkNotFoundError
      | VersieStorageError
      | InvalidBookmarkNameError
      | BookmarkAlreadyExistsError
    >
  > {
    const old = this._bookmarks.getBookmark(oldName)
    if (old === null) return Result.error(new BookmarkNotFoundError(oldName))

    // Check if new name already exists
    if (this._bookmarks.getBookmark(newName) !== null) {
      return Result.error(new BookmarkAlreadyExistsError(newName))
    }

    const updatedResult = Bookmark.create(newName, old.commit, old.createdOn)
    if (!updatedResult.ok) return updatedResult

    const updated = updatedResult.value
    await this.storage.removeBookmark(oldName)
    await this.storage.setBookmark(updated)

    this._bookmarks.remove(oldName)
    this._bookmarks.add(updated)
    return Result.ok(updated)
  }

  getAllBookmarks() {
    return this._bookmarks.getAllBookmarks()
  }

  getBookmark(name: string) {
    return this._bookmarks.getBookmark(name)
  }

  /**
   * Get history
   * @param n - How far to go back
   */
  history(
    n: number,
    start?: Commit<M>,
  ): AsyncResult<HistoryItem<M>[], ParseError | VersieStorageError> {
    return Result.fromAsync(async () => {
      /** TODO(perf): Make more efficient by querying commits by same author around that time and caching those commits */
      let next: Commit<M> | null = start ?? this._head
      const history: HistoryItem<M>[] = []
      for (let i = 0; i < n; i++) {
        if (next === null) break
        const bookmarks =
          this._bookmarks.bookmarkLookup(await next.hash()) ?? []
        history.push({ commit: next, bookmarks })

        if (typeof next.parent === 'undefined') break
        const parentResult = await this.storage.getCommit(next.parent)
        if (!parentResult.ok) {
          return Result.error(parentResult.error)
        }
        if (parentResult.value === null) {
          break
        }
        next = parentResult.value
      }
      return Result.ok(history)
    })
  }

  getCommit(hash: CommitHash) {
    return this.storage.getCommit(hash)
  }

  getCommitData(tree: Tree) {
    return this.storage.getCommitData(tree)
  }

  /**
   * Get all commits from storage
   */
  getAllCommits() {
    return this.storage.getAllCommits()
  }

  /**
   * Create a new commit on current head and point head to this commit
   *
   * @returns null in case nothing changed
   * */
  commit(
    /** The value to be stored and comitted */
    changes: ChangeSet,
    /** Metadata related to this commit */
    metadata: M,
  ) {
    //: AsyncResult<
    // Commit<M> | null,
    // | BookmarkNotFoundError
    // | StorageError
    // | BookmarkAlreadyExistsError
    // | DeltizingError
    // | BlobNotFoundError
    // >
    return Result.fromAsync(async () => {
      const tree = await changes.toTree()
      // don't commit if nothing changed
      if (
        this._head &&
        tree.compare(this._head.tree) &&
        ((this._head.metadata === undefined && metadata === undefined) ||
          (this._head.metadata !== undefined &&
            metadata !== undefined &&
            this._head.metadata.compare(metadata)))
      ) {
        return Result.ok(null)
      }

      const commit = new Commit(
        new Date(),
        metadata,
        tree,
        this._head ? await this._head.hash() : undefined,
      )

      const setCommitResult = await this.storage.setCommit(commit, changes)
      if (!setCommitResult.ok) return setCommitResult

      this._setHead(commit)
      return Result.ok(commit)
    })
  }

  /**
   * Set head to `hash` and return a `Checkout`
   * */
  checkout(
    hash: CommitHash,
  ): AsyncResult<
    Checkout<M>,
    | ParseError
    | StorageError
    | CommitNotFoundError
    | BlobNotFoundError
    | BookmarkNotFoundError
    | BookmarkAlreadyExistsError
    | DeltizingError
  > {
    return Result.fromAsync(async () => {
      const headHash = await this.headHash()
      // if commit is head just get commit data
      if (this._head && headHash && hash.compare(headHash)) {
        const blobResult = await this.getCommitData(this._head.tree)
        if (!blobResult.ok) return blobResult
        const data = blobResult.value
        return Result.ok({ commit: this._head, data })
      }

      const commitResult = await this.getCommit(hash)
      if (!commitResult.ok) return commitResult
      const commit = commitResult.value
      if (commit === null) return Result.error(new CommitNotFoundError(hash))

      const blobResult = await this.getCommitData(commit.tree)
      if (!blobResult.ok) return blobResult
      const data = blobResult.value

      this._setHead(commit)

      return Result.ok({ commit, data })
    })
  }
}
