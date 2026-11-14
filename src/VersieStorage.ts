import { AsyncResult, Result } from 'typescript-result'
import { ZodError } from 'zod'
import { Bookmark, BookmarkJson, bookmarkSchema } from './Bookmark'
import { ChangeSet } from './ChangeSet'
import { Commit, CommitHash, MetaData } from './Commit'
import { Storage, StorageCommitData } from './Storage'
import { Tree } from './Tree'
import {
  BlobNotFoundError,
  BookmarkAlreadyExistsError,
  BookmarkNotFoundError,
  DeltizingError,
} from './VersieError'

export type Data = Map<string, string>

export class StorageError extends Error {
  readonly type = 'storage-error'

  constructor(error: Error) {
    super(error.message)
    this.name = 'StorageError'

    // Preserve stack trace from wrapped error when available.
    this.stack = error.stack ?? this.stack

    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class ParseError extends Error {
  readonly type = 'parse-error'

  constructor(error: ZodError) {
    super(`Failed to parse: ${error.message}`)
    this.name = this.constructor.name
  }
}

export type VersieStorageError =
  | ParseError
  | StorageError
  | DeltizingError
  | BlobNotFoundError
  | BookmarkNotFoundError
  | BookmarkAlreadyExistsError

/** VCS Storage wrapper for error handling of storage data */
export class VersieStorage<M extends MetaData> {
  constructor(private readonly storage: Storage<M>) {}

  private toStorageError(error: unknown): VersieStorageError {
    if (error instanceof ParseError) return error
    if (error instanceof StorageError) return error
    if (error instanceof DeltizingError) return error
    if (error instanceof BlobNotFoundError) return error
    if (error instanceof BookmarkAlreadyExistsError) return error
    if (error instanceof BookmarkNotFoundError) return error
    if (error instanceof Error) return new StorageError(error)
    return new StorageError(new Error(String(error)))
  }

  setBookmark(bookmark: Bookmark): AsyncResult<void, VersieStorageError> {
    return Result.fromAsync(async () => {
      try {
        await this.storage.setBookmark(bookmark)
        return Result.ok()
      } catch (error) {
        return Result.error(this.toStorageError(error))
      }
    })
  }

  removeBookmark(name: string): AsyncResult<void, VersieStorageError> {
    return Result.fromAsync(async () => {
      try {
        await this.storage.removeBookmark(name)
        return Result.ok()
      } catch (error) {
        return Result.error(this.toStorageError(error))
      }
    })
  }

  getCommit(
    hash: CommitHash,
  ): AsyncResult<Commit<M> | null, ParseError | VersieStorageError> {
    return Result.fromAsync(async () => {
      try {
        return Result.ok(await this.storage.getCommit(hash))
      } catch (error) {
        return Result.error(this.toStorageError(error))
      }
    })
  }

  getCommitData(tree: Tree): AsyncResult<Data, VersieStorageError> {
    return Result.fromAsync(async () => {
      let data: StorageCommitData | null
      try {
        data = await this.storage.getCommitData(tree)
      } catch (error) {
        return Result.error(this.toStorageError(error))
      }

      for (const [path, hash] of tree) {
        const value = data.get(path)
        if (value === undefined || value === null) {
          return Result.error(new BlobNotFoundError(hash))
        }
      }

      return Result.ok(data as Data)
    })
  }

  setCommit(
    commit: Commit<M>,
    data: ChangeSet,
  ): AsyncResult<void, VersieStorageError> {
    return Result.fromAsync(async () => {
      try {
        await this.storage.setCommit(commit, data)
        return Result.ok()
      } catch (error) {
        return Result.error(this.toStorageError(error))
      }
    })
  }

  getAllBookmarks(): AsyncResult<Bookmark[], ParseError | VersieStorageError> {
    return Result.fromAsync(async () => {
      let rawList: BookmarkJson[]
      try {
        rawList = await this.storage.getAllBookmarks()
      } catch (error) {
        return Result.error(this.toStorageError(error))
      }

      const bookmarks: Bookmark[] = []
      for (const raw of rawList) {
        const parsed = bookmarkSchema.safeParse(raw)
        if (!parsed.success) return Result.error(new ParseError(parsed.error))

        bookmarks.push(parsed.data)
      }
      return Result.ok(bookmarks)
    })
  }

  getAllCommits(): AsyncResult<Commit<M>[], ParseError | VersieStorageError> {
    return Result.fromAsync(async () => {
      try {
        return Result.ok(await this.storage.getAllCommits())
      } catch (error) {
        return Result.error(this.toStorageError(error))
      }
    })
  }
}
