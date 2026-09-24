/**
 * Public storage surface for FILE_DOWNLOADS benefits. Senly stores only the object
 * key and metadata; bytes are served through short-lived signed URLs.
 */
export type {
	StorageAdapter,
	StoragePutInput,
	StorageSignedUrlOptions,
} from "@/core/types/storage";
export { memoryStorageAdapter } from "./memory-storage-adapter";
export type { S3StorageConfig } from "./s3-storage-adapter";
export { s3StorageAdapter } from "./s3-storage-adapter";
