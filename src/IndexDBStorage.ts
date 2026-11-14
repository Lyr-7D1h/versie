import { AsyncResult, Result } from 'typescript-result'
import { Bookmark, BookmarkJson } from './Bookmark'
import { ChangeSet } from './ChangeSet'
import {
  BlobHash,
  Commit,
  CommitHash,
  CommitJson,
  MetaData,
  MetaJsonOf,
  ParseMetadata,
  commitSchema,
} from './Commit'
import { BlobCache, DeltizedBlob, Deltizer } from './Deltizer'
import { Sha256Hash } from './Sha256Hash'
import { JsonValue, Storage, StorageCommitData } from './Storage'
import { Tree } from './Tree'
import { ParseError } from './VersieStorage'

export const COMMITS_STORE = 'commits'
export const BLOB_STORE = 'blobs'
export const BOOKMARKS_STORE = 'bookmarks'
export type StoreName =
  | typeof COMMITS_STORE
  | typeof BLOB_STORE
  | typeof BOOKMARKS_STORE

const VERSION = 2

function unknownErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function isConstraintError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'ConstraintError'
}

class IndexDBStorageCreateBaseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = this.constructor.name
  }
}

export class IndexDBStorageOpenError extends IndexDBStorageCreateBaseError {
  readonly type = 'indexdb-open-error'

  constructor(error: unknown) {
    super(`failed to open index db: ${unknownErrorMessage(error)}`)
  }
}

export class IndexDBStorageUpgradeError extends IndexDBStorageCreateBaseError {
  readonly type = 'indexdb-upgrade-error'

  constructor(error: unknown) {
    super(`failed to upgrade index db: ${unknownErrorMessage(error)}`)
  }
}

export type IndexDBStorageCreateError =
  | IndexDBStorageOpenError
  | IndexDBStorageUpgradeError

export type IndexDBStorageOptions<M extends MetaData> = {
  /** Parse serialized commit metadata back into its typed in-memory representation */
  parseMetadata: ParseMetadata<M>
  /**
   * Change how delta blobs are fetched, for reconstructing full blobs
   *
   * Useful in the case of blobs being stored outside of IndexDb
   */
  lookupDeltaBlob?: (
    indexdb: IndexDBStorage<M>,
    hash: BlobHash,
  ) => Promise<DeltizedBlob | null>
  /** Optional delta chain cap forwarded to Deltizer */
  maxDeltaChainCount?: number
  /** Optional cache implementation forwarded to Deltizer */
  deltaCache?: BlobCache
}

/** Handle migrations  */
function migrations(oldVersion: number, db: IDBDatabase) {
  if (oldVersion < 1) {
    db.createObjectStore(BLOB_STORE)

    let os = db.createObjectStore(COMMITS_STORE)
    os.createIndex('parent', 'parent')

    os = db.createObjectStore(BOOKMARKS_STORE)
    os.createIndex('name', 'name')
    os.createIndex('commit', 'commit')
    os.createIndex('createdOn', 'createdOn')
    return
  }
  if (oldVersion === 1) {
    // v1 databases were written with the old commit format ({blob} instead of
    // {data}) and there is no migration path — reject them instead of letting
    // reads fail with parse errors later.
    throw new Error(
      'Storage version 1 is not supported: the v1 commit format cannot be migrated, version 2 is the only valid version',
    )
  }
}

/** Entry point for fetching all data */
export class IndexDBStorage<M extends MetaData> implements Storage<M> {
  static create<M extends MetaData>(
    options: IndexDBStorageOptions<M>,
  ): AsyncResult<
    { indexdb: IndexDBStorage<M>; persisted: boolean },
    IndexDBStorageCreateError
  > {
    return Result.fromAsync(async () => {
      // Make storage persistent https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria#does_browser-stored_data_persist
      let persisted = false
      try {
        persisted = await navigator.storage.persisted()
      } catch {
        persisted = false
      }

      if (!persisted) {
        try {
          persisted = await navigator.storage.persist()
        } catch {
          persisted = false
        }
      }

      return await new Promise<
        Result<
          { indexdb: IndexDBStorage<M>; persisted: boolean },
          IndexDBStorageOpenError | IndexDBStorageUpgradeError
        >
      >((resolve) => {
        const req = indexedDB.open('versie', VERSION)
        let settled = false

        const resolveOnce = (
          value: Result<
            { indexdb: IndexDBStorage<M>; persisted: boolean },
            IndexDBStorageOpenError | IndexDBStorageUpgradeError
          >,
        ) => {
          if (settled) return
          settled = true
          resolve(value)
        }

        req.onerror = () => {
          resolveOnce(Result.error(new IndexDBStorageOpenError(req.error)))
        }

        req.onsuccess = () => {
          resolveOnce(
            Result.ok({
              indexdb: new IndexDBStorage(req.result, options),
              persisted,
            }),
          )
        }

        req.onupgradeneeded = (event) => {
          if (event.target === null) {
            resolveOnce(
              Result.error(
                new IndexDBStorageUpgradeError('missing event target'),
              ),
            )
            return
          }
          if (!('result' in event.target)) {
            resolveOnce(
              Result.error(
                new IndexDBStorageUpgradeError('event target missing result'),
              ),
            )
            return
          }

          const db = event.target.result as IDBDatabase
          db.onerror = () => {
            resolveOnce(
              Result.error(
                new IndexDBStorageUpgradeError('database error during upgrade'),
              ),
            )
          }

          try {
            migrations(event.oldVersion, db)
          } catch (error) {
            db.close()
            resolveOnce(Result.error(new IndexDBStorageUpgradeError(error)))
          }
        }
      })
    })
  }

  readonly deltizer: Deltizer
  private readonly parseMetadata: ParseMetadata<M>
  private constructor(
    private readonly db: IDBDatabase,
    options: IndexDBStorageOptions<M>,
  ) {
    this.parseMetadata = options.parseMetadata
    const lookup =
      options.lookupDeltaBlob != null
        ? (hash: BlobHash) => options.lookupDeltaBlob!(this, hash)
        : (hash: BlobHash) => this.get(BLOB_STORE, hash)
    this.deltizer = new Deltizer(
      lookup,
      options.maxDeltaChainCount,
      options.deltaCache,
    )
  }

  async getCommit(hash: CommitHash): Promise<Commit<M> | null> {
    const json = await this.get(COMMITS_STORE, hash)
    if (json === null) return null
    return this.parseCommit(json)
  }
  async getCommitData(tree: Tree): Promise<StorageCommitData> {
    const data = []
    for (const [key, hash] of tree) {
      data.push(
        (async () => {
          return [key, await this.deltizer.reconstruct(hash)] as [
            string,
            string | null,
          ]
        })(),
      )
    }
    return (await Promise.all(data)).reduce((a, [key, data]) => {
      a.set(key, data)
      return a
    }, new Map<string, string | null>())
  }
  getBookmark(name: string): Promise<JsonValue | null> {
    return this.get(BOOKMARKS_STORE, name) as Promise<JsonValue | null>
  }
  getAllBookmarks(): Promise<BookmarkJson[]> {
    return this.getAll(BOOKMARKS_STORE) as unknown as Promise<BookmarkJson[]>
  }
  async getAllCommits(): Promise<Commit<M>[]> {
    const jsons = await this.getAll(COMMITS_STORE)
    return (jsons as unknown as CommitJson<MetaJsonOf<M>>[]).map((json) =>
      this.parseCommit(json),
    )
  }

  /** Reconstruct a `Commit` from its stored json shape */
  private parseCommit(json: CommitJson<MetaJsonOf<M>>): Commit<M> {
    const parsed = commitSchema.safeParse(json)
    if (!parsed.success) throw new ParseError(parsed.error)

    return new Commit(
      parsed.data.createdOn,
      parsed.data.metadata === undefined
        ? undefined
        : this.parseMetadata(parsed.data.metadata as MetaJsonOf<M>),
      new Tree(Object.entries(parsed.data.data)),
      parsed.data.parent,
    )
  }

  removeBookmark(id: string): Promise<void> {
    return this.delete(BOOKMARKS_STORE, id)
  }
  setBookmark(bookmark: Bookmark): Promise<void> {
    return this.add(BOOKMARKS_STORE, bookmark.name, bookmark.toJson())
  }

  /** Construct and store a `DeltizedBlob` for a given commit and full data  */
  async setCommit(commit: Commit<M>, data: ChangeSet): Promise<void> {
    let parentCommit: null | Commit<M> = null
    if (commit.parent) {
      parentCommit = await this.getCommit(commit.parent)
      if (parentCommit === null) throw Error("Parent commit doesn't exist")
    }

    // TODO(perf): set most recently used non deltized leaf commit blob in delta cache. To prevent reconstructing on every new commit when there you just did a commit
    const blobs: [BlobHash, DeltizedBlob][] = await Promise.all(
      (await data.dirty())
        .map(
          ([path, hash, data]): [
            string,
            BlobHash,
            string,
            BlobHash | undefined,
          ] => [
            path,
            hash,
            data,
            parentCommit != null ? parentCommit.tree.get(path) : undefined,
          ],
        )
        .filter(
          ([_, hash, __, parent]) =>
            typeof parent === 'undefined' || !parent.compare(hash),
        )
        .map(async ([_, hash, data, parent]) => {
          const { data: bytes } = await this.deltizer.construct(data, parent)
          return [hash, bytes]
        }),
    )

    const commitHash = await commit.hash()
    const trans = this.db.transaction([COMMITS_STORE, BLOB_STORE], 'readwrite')
    await new Promise<void>((resolve, reject) => {
      const store = (storeName: StoreName, value: unknown, key: Sha256Hash) => {
        const store = trans.objectStore(storeName)
        const req = store.add(value, key)
        req.onerror = (event) => {
          // https://www.w3.org/TR/IndexedDB/#ref-for-dom-idbobjectstore-add - duplicate key => ConstraintError
          if (isConstraintError(req.error)) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
          const err =
            trans.error ?? (event.target as IDBRequest | undefined)?.error
          reject(
            new Error(
              `Failed to add to ${storeName}: ${err?.message ?? 'unknown error'}`,
            ),
          )
        }
      }
      trans.oncomplete = () => {
        resolve()
      }
      trans.onerror = (event) => {
        if (
          isConstraintError(
            trans.error ?? (event.target as IDBRequest | undefined)?.error,
          )
        ) {
          resolve()
          return
        }
        const err =
          trans.error ?? (event.target as IDBRequest | undefined)?.error
        reject(
          new Error(
            `Failed to create commit transaction: ${err?.message ?? 'unknown error'}`,
          ),
        )
      }
      store('commits', commit.toJson(), commitHash)
      for (const [hash, bytes] of blobs) {
        store('blobs', bytes, hash)
      }
    })
  }

  async add(
    storeName: typeof COMMITS_STORE,
    id: CommitHash,
    /** Commit as json value */
    value: CommitJson<MetaJsonOf<M>>,
  ): Promise<void>
  async add(
    storeName: typeof BLOB_STORE,
    id: BlobHash,
    /** Compressed delta blob */
    value: Uint8Array,
  ): Promise<void>
  async add(
    storeName: typeof BOOKMARKS_STORE,
    id: string,
    /** Bookmark as json value */
    value: BookmarkJson,
  ): Promise<void>
  async add(storeName: StoreName, id: IDBValidKey, value: unknown) {
    const trans = this.db.transaction(storeName, 'readwrite')
    await new Promise<void>((resolve, reject) => {
      trans.oncomplete = () => {
        resolve()
      }
      trans.onerror = (_e) => {
        reject(new Error(`failed to set value: ${trans.error?.message ?? ''}`))
      }

      const store = trans.objectStore(storeName)
      const req = store.add(value, id)
      req.onsuccess = () => {
        resolve()
      }
      req.onerror = (e) => {
        // don't error if already exists
        // https://www.w3.org/TR/IndexedDB/#ref-for-dom-idbobjectstore-add — duplicate key → ConstraintError
        if (isConstraintError(req.error)) {
          e.preventDefault()
          resolve()
          return
        }
        reject(new Error(`failed to set item: ${req.error?.message ?? ''}`))
      }
    })
  }
  delete(storeName: typeof BOOKMARKS_STORE, name: string): Promise<void>
  async delete(storeName: StoreName, id: IDBValidKey) {
    const trans = this.db.transaction(storeName, 'readwrite')
    await new Promise<void>((resolve, reject) => {
      trans.oncomplete = () => {
        resolve()
      }
      trans.onerror = (_e) => {
        reject(
          new Error(`failed to delete value: ${trans.error?.message ?? ''}`),
        )
      }

      const store = trans.objectStore(storeName)
      const req = store.delete(id)
      req.onsuccess = () => {
        resolve()
      }
      req.onerror = (_e) => {
        reject(new Error(`failed to delete item: ${req.error?.message ?? ''}`))
      }
    })
  }

  /** Get compressed delta blob */
  async get(
    storeName: typeof BLOB_STORE,
    hash: BlobHash,
  ): Promise<DeltizedBlob | null>
  /** Get commit json */
  async get(
    storeName: typeof COMMITS_STORE,
    hash: CommitHash,
  ): Promise<CommitJson<MetaJsonOf<M>> | null>
  /** Get bookmark json */
  async get(
    storeName: typeof BOOKMARKS_STORE,
    name: string,
  ): Promise<BookmarkJson | null>
  async get(
    storeName: StoreName,
    query: IDBValidKey | IDBKeyRange,
  ): Promise<
    CommitJson<MetaJsonOf<M>> | BookmarkJson | JsonValue | Uint8Array | null
  > {
    const trans = this.db.transaction(storeName)
    return await new Promise((resolve, reject) => {
      trans.onerror = (_e) => {
        reject(new Error(`failed to set value: ${trans.error?.message ?? ''}`))
      }
      const store = trans.objectStore(storeName)
      const req = store.get(query)
      req.onsuccess = () => {
        if (typeof req.result === 'undefined') {
          resolve(null)
          return
        }
        resolve(req.result as JsonValue)
      }
      req.onerror = (_e) => {
        reject(new Error(`failed to get item: ${req.error?.message ?? ''}`))
      }
    })
  }
  async getAll(storename: StoreName): Promise<JsonValue[]> {
    const trans = this.db.transaction(storename, 'readonly')
    return await new Promise((resolve, reject) => {
      trans.onerror = (_e) => {
        reject(
          new Error(`failed to get all commits: ${trans.error?.message ?? ''}`),
        )
      }
      const store = trans.objectStore(storename)
      const req = store.getAll()
      req.onsuccess = () => {
        resolve(req.result)
      }
      req.onerror = (_e) => {
        reject(
          new Error(`failed to get all commits: ${req.error?.message ?? ''}`),
        )
      }
    })
  }

  /**
   * Import indexdb data
   *
   * NOTE: Skips inner validation due to performance overhead
   * */
  async import(data: IndexdbImport) {
    if (data.version !== VERSION) {
      throw Error('Import version mismatch')
    }
    const trans = this.db.transaction(
      [COMMITS_STORE, BLOB_STORE, BOOKMARKS_STORE],
      'readwrite',
    )

    const writeEntries = (
      store: IDBObjectStore,
      entries: Array<{ key: string; value: JsonValue }>,
      isKeyBinary: boolean,
      isValueBinary: boolean,
      reject: (reason?: unknown) => void,
    ) => {
      for (const entry of entries) {
        const key = isKeyBinary
          ? Sha256Hash.fromBase64(entry.key, true)
          : entry.key
        const value = isValueBinary
          ? dataFromString(entry.value as string)
          : entry.value
        const req = store.put(value, key)
        req.onerror = () => {
          reject(
            new Error(
              `Import write failed for ${store.name}: ${req.error?.message ?? ''}`,
            ),
          )
        }
      }
    }

    await new Promise<void>((resolve, reject) => {
      trans.oncomplete = () => {
        resolve()
      }
      trans.onerror = (_e) => {
        reject(
          new Error(`Import transaction failed: ${trans.error?.message ?? ''}`),
        )
      }

      if (data.commits) {
        const commitsStore = trans.objectStore(COMMITS_STORE)
        writeEntries(commitsStore, data.commits, true, false, reject)
      }
      if (data.bookmarks) {
        const bookmarksStore = trans.objectStore(BOOKMARKS_STORE)
        writeEntries(bookmarksStore, data.bookmarks, false, false, reject)
      }
      if (data.blobs) {
        const blobsStore = trans.objectStore(BLOB_STORE)
        writeEntries(blobsStore, data.blobs, true, true, reject)
      }
    })
  }

  /**
   * export indexdb data
   *
   * NOTE: Skips inner validation due to performance overhead
   * */
  async export(
    opts: ExportOptions = { commits: true, blobs: true, bookmarks: true },
  ): Promise<IndexdbImport> {
    const stores = []
    stores.push(opts.commits ? COMMITS_STORE : null)
    stores.push(opts.bookmarks ? BOOKMARKS_STORE : null)
    stores.push(opts.blobs ? BLOB_STORE : null)
    const [commits, bookmarks, blobs] = await Promise.all(
      stores.map((storeName) => {
        if (storeName === null) return Promise.resolve()
        const t = this.db.transaction(storeName, 'readonly')
        return new Promise<Array<{ key: string; value: JsonValue }>>(
          (resolve, reject) => {
            t.onerror = (_e) => {
              reject(
                new Error(
                  `Export transaction failed: ${t.error?.message ?? ''}`,
                ),
              )
            }
            const store = t.objectStore(storeName)
            const req = store.openCursor()
            const results: Array<{ key: string; value: JsonValue }> = []

            req.onsuccess = () => {
              const cursor = req.result
              if (cursor) {
                // Convert key to string
                let keyStr: string
                const key = cursor.key

                const isBinaryKeyStore =
                  storeName === COMMITS_STORE || storeName === BLOB_STORE

                const isBinaryValueStore = storeName === BLOB_STORE

                if (isBinaryKeyStore) {
                  // cursor.key for binary stores is returned as ArrayBuffer per IDB spec
                  const normalizedKeyBytes = new Uint8Array(key as ArrayBuffer)
                  keyStr = Sha256Hash.create(normalizedKeyBytes).toBase64(true)
                } else if (typeof key === 'string') {
                  keyStr = key
                } else if (typeof key === 'number') {
                  keyStr = key.toString()
                } else {
                  keyStr = JSON.stringify(key)
                }

                results.push({
                  key: keyStr,
                  value: isBinaryValueStore
                    ? dataToString(cursor.value as Uint8Array)
                    : (cursor.value as JsonValue),
                })
                cursor.continue()
              } else {
                // No more entries
                resolve(results)
              }
            }

            req.onerror = (_e) => {
              reject(new Error(`Export failed ${req.error?.message ?? ''}`))
            }
          },
        )
      }),
    )

    return {
      version: VERSION,
      commits: commits!,
      blobs: blobs!,
      bookmarks: bookmarks!,
    }
  }
}

function dataToString(value: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < value.length; i += chunkSize) {
    const chunk = value.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

function dataFromString(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export interface ExportOptions {
  bookmarks?: boolean
  commits?: boolean
  blobs?: boolean
}

/** A generic type for importing and exporting data */
export interface IndexdbImport {
  version: number
  bookmarks?: Array<{ key: string; value: JsonValue }>
  commits?: Array<{ key: string; value: JsonValue }>
  blobs?: Array<{ key: string; value: JsonValue }>
}
