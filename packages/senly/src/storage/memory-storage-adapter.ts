import { Buffer } from "node:buffer";

import type {
	StorageAdapter,
	StoragePutInput,
	StorageSignedUrlOptions,
} from "@/core/types/storage";

const DEFAULT_EXPIRES_SECONDS = 300;

/**
 * In-memory StorageAdapter for tests and local development: bytes in a Map and
 * fake expiring `memory://` URLs. NOT for production (no persistence or access control).
 */
export const memoryStorageAdapter = (): StorageAdapter & {
	/** Test helper: read stored bytes back. */
	read(key: string): Uint8Array | undefined;
	/** Test helper: how many objects are stored. */
	size(): number;
} => {
	const store = new Map<string, { body: Uint8Array; contentType?: string }>();

	const toBytes = (body: StoragePutInput["body"]): Uint8Array => {
		if (body instanceof Uint8Array) return Buffer.from(body);
		// ReadableStream is not materialised by the fake — tests pass Buffers.
		throw new Error(
			"memoryStorageAdapter: pass a Buffer or Uint8Array (streams unsupported in the fake)",
		);
	};

	return {
		async put(input: StoragePutInput): Promise<void> {
			store.set(input.key, {
				body: toBytes(input.body),
				contentType: input.contentType,
			});
		},

		async getSignedUrl(
			key: string,
			options?: StorageSignedUrlOptions,
		): Promise<string> {
			if (!store.has(key)) {
				throw new Error(`memoryStorageAdapter: no object at key '${key}'`);
			}
			const ttl = options?.expiresInSeconds ?? DEFAULT_EXPIRES_SECONDS;
			const params = new URLSearchParams({ ttl: String(ttl) });
			if (options?.downloadFilename) {
				params.set("filename", options.downloadFilename);
			}
			return `memory://${encodeURIComponent(key)}?${params.toString()}`;
		},

		async delete(key: string): Promise<void> {
			store.delete(key);
		},

		read(key: string): Uint8Array | undefined {
			return store.get(key)?.body;
		},

		size(): number {
			return store.size;
		},
	};
};
