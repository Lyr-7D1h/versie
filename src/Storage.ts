import { Bookmark, BookmarkJson } from './Bookmark'
import { ChangeSet } from './ChangeSet'
import { Commit, CommitHash, MetaData } from './Commit'
import { Tree } from './Tree'

export type JsonPrimitive = string | number | boolean
export type JsonValue =
  | JsonPrimitive
  | (JsonValue | null)[]
  | { [key: string]: JsonValue | null }

/** Data type returned by the storage layer. Can return null for missing items. */
export type StorageCommitData = Map<string, string | null>

/** Generic storage interface for fetching and storing vcs objects */
export interface Storage<M extends MetaData = undefined> {
  /** Get a single commit */
  getCommit(hash: CommitHash): Promise<Commit<M> | null>
  /** Return the full commit data */
  getCommitData(tree: Tree): Promise<StorageCommitData>

  /**
   * Store a commit with its corresponding data, where `commit.tree` holds the hashes of `data`'s blobs
   * */
  setCommit(commit: Commit<M>, data: ChangeSet): Promise<void>
  /** Set a new bookmark if it doesn't already exist */
  setBookmark(bookmark: Bookmark): Promise<void>
  removeBookmark(name: string): Promise<void>

  /** Get all commits */
  getAllCommits(): Promise<Commit<M>[]>
  /** Get all bookmarks */
  getAllBookmarks(): Promise<BookmarkJson[]>
}
