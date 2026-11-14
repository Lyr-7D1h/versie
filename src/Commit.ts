import { z } from 'zod'
import { Sha256Hash } from './Sha256Hash'
import { JsonValue } from './Storage'
import { Tagged } from './Tagged'
import { Tree } from './Tree'

export const commitHashSchema = Sha256Hash.schema as z.ZodPipe<
  z.ZodString,
  z.ZodTransform<CommitHash, string>
>
export type CommitHash = Tagged<Sha256Hash, 'CommitHash'>

export const blobHashSchema = Sha256Hash.schema as z.ZodPipe<
  z.ZodString,
  z.ZodTransform<BlobHash, string>
>
export type BlobHash = Tagged<Sha256Hash, 'BlobHash'>

/** Version stored in bits 7-4 of the commit header byte */
const HEADER_VERSION = 0x0

export const dateNumberSchema = z
  .number()
  .refine((epoch) => !isNaN(new Date(epoch).getTime()), 'Invalid timestamp')
  .transform((n) => new Date(n))
export const commitSchema = z.object({
  data: z.record(z.string(), blobHashSchema),
  parent: commitHashSchema.optional(),
  createdOn: dateNumberSchema,
  metadata: z.unknown().optional(),
})

export interface CommitMetadataInterface<TJson extends JsonValue = JsonValue> {
  toBytes(): Uint8Array
  fromBytes(bytes: Uint8Array): CommitMetadataInterface
  toJson(): TJson
  /**
   * Return true when `this` is the same as `meta`
   *
   * NOTE: metadata has to change in order to commit
   */
  compare(meta: this): boolean
}

export type MetaData = CommitMetadataInterface | undefined

/** Extracts the JSON shape of metadata from a MetaData type parameter */
export type MetaJsonOf<M extends MetaData> =
  M extends CommitMetadataInterface<infer TJson> ? TJson : undefined

/** Parses serialized metadata back into its strongly typed in-memory representation */
export type ParseMetadata<M extends MetaData> = (metadata: MetaJsonOf<M>) => M

export type CommitJson<
  TMeta extends JsonValue | undefined = JsonValue | undefined,
> = {
  createdOn: number
  metadata: TMeta
  parent?: string
  data: Record<string, string>
}
/**
 * Commit of a change made
 */
export class Commit<M extends MetaData = undefined> {
  constructor(
    readonly createdOn: Date,
    readonly metadata: M | undefined,
    /** Hashes of the blobs of code */
    readonly tree: Tree,
    /** Hash of parent commit */
    readonly parent?: CommitHash,
  ) {}

  /**
   * header {1} - timestamp {8} - parent hash {32|0} - data {32|x} - metadata {0|x}
   *
   * header bits: 7-4 version (`0`), 1 parent present, 0 metadata present
   */
  toBytes(): Uint8Array<ArrayBuffer> {
    const metadata = this.metadata?.toBytes()

    const data = this.tree.toBytes()
    const header =
      (HEADER_VERSION << 4) | // bits 7-4: version
      (this.parent ? 1 << 1 : 0) | // bit 1: parent present
      (metadata ? 1 << 0 : 0) // bit 0: metadata present

    const out = new Uint8Array(
      1 +
        8 +
        (this.parent ? 32 : 0) +
        data.byteLength +
        (metadata?.byteLength ?? 0),
    )
    const view = new DataView(out.buffer)

    out[0] = header
    view.setFloat64(1, this.createdOn.getTime()) // timestamp, big-endian

    let pos = 9
    if (this.parent) {
      out.set(this.parent, pos) // Parent hash (32 bytes)
      pos += 32
    }

    out.set(data, pos)
    pos += data.byteLength
    if (metadata) out.set(metadata, pos)

    return out
  }

  /**
   * Parse a commit from its binary encoding (see {@link toBytes})
   *
   * Metadata has no self-describing byte format, so pass `metadataFromBytes`
   * to reconstruct it; it is required when the header flags metadata present.
   */
  static fromBytes<M extends MetaData>(
    bytes: Uint8Array,
    metadataFromBytes?: (bytes: Uint8Array) => M,
  ): Commit<M> {
    if (bytes.byteLength < 9) {
      throw new Error(
        `Commit bytes too short (${bytes.byteLength}), expected at least 9`,
      )
    }
    const buf = new Uint8Array(bytes) // copy so the backing buffer is exact
    const view = new DataView(buf.buffer)
    const header = buf[0]!

    const version = header >> 4
    if (version !== HEADER_VERSION) {
      throw new Error(`Unsupported commit version ${version}`)
    }
    const hasParent = (header & 0b10) !== 0
    const hasMetadata = (header & 0b1) !== 0

    const createdOn = new Date(view.getFloat64(1))

    let pos = 1 + 8
    let parent: CommitHash | undefined
    if (hasParent) {
      parent = Sha256Hash.create(buf.slice(pos, pos + 32)) as CommitHash
      pos += 32
    }

    // Tree bytes are self-describing; parse them to find where metadata begins
    const { tree, bytesRead } = Tree.fromBytes(buf.subarray(pos))
    pos += bytesRead

    let metadata: M | undefined
    if (hasMetadata) {
      if (!metadataFromBytes) {
        throw new Error(
          'Cannot parse commit metadata: metadataFromBytes factory is required',
        )
      }
      metadata = metadataFromBytes(buf.slice(pos))
    }

    if (!hasMetadata && pos !== buf.byteLength) {
      throw new Error(
        `Commit bytes have ${buf.byteLength - pos} trailing bytes`,
      )
    }

    return new Commit<M>(createdOn, metadata, tree, parent)
  }

  /** Convert data to a hash */
  async hash(): Promise<CommitHash> {
    return (await Sha256Hash.fromBytes(this.toBytes())) as CommitHash
  }

  /** Get a json serializable object with only primitive types */
  toJson(): CommitJson<MetaJsonOf<M>> {
    const { metadata, tree: data, parent, createdOn } = this
    const res = {
      createdOn: createdOn.getTime(),
      parent: parent?.toHex(),
      data: data.toJson(),
      ...(metadata ? { metadata: metadata.toJson() } : {}),
    } as CommitJson<MetaJsonOf<M>>
    return res
  }
}
