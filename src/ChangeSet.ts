import { BlobHash } from './Commit'
import { Sha256Hash } from './Sha256Hash'
import { Tree } from './Tree'

/**
 * Represents the data that got changed in between commits
 *
 * It maps paths to either whole changed files or the untouched file with its hash
 */
export class ChangeSet extends Map<string, string | BlobHash> {
  fromString(data: string) {
    const m = new ChangeSet()
    m.set('', data)
    return m
  }

  async toTree() {
    const tree = new Tree()
    for (const [path, data] of this) {
      const blob =
        typeof data === 'string'
          ? ((await Sha256Hash.fromString(data)) as BlobHash)
          : data
      tree.set(path, blob)
    }
    return tree
  }

  /** Returns dirty [path, hash, data] */
  async dirty(): Promise<[string, BlobHash, string][]> {
    const values = new Array<[string, string]>()
    for (const [path, data] of this) {
      if (typeof data === 'string') values.push([path, data])
    }
    const hashes = (await Promise.all(
      values.map(([_, data]) => Sha256Hash.fromString(data)),
    )) as BlobHash[]

    return values.map((v, i) => [v[0], hashes[i]!, v[1]])
  }
}
