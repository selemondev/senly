/**
 * Public storage surface for FILE_DOWNLOADS benefits.
 *
 * Re-exports the `StorageAdapter` contract and the shipped adapters so hosts can
 * `import { s3StorageAdapter } from "@senly/core/storage"` and inject their own bucket
 * via `createSenly({ storage })`. Senly never hosts benefit files itself — it
 * stores only the object key + metadata and serves bytes through short-lived
 * signed URLs.
 */
export type {
	StorageAdapter,
	StoragePutInput,
	StorageSignedUrlOptions,
} from "@/core/types/storage";
export { memoryStorageAdapter } from "./memory-storage-adapter";
export type { S3StorageConfig } from "./s3-storage-adapter";
export { s3StorageAdapter } from "./s3-storage-adapter";
