/**
 * Pluggable object storage for FILE_DOWNLOADS benefits.
 *
 * Senly never hosts benefit files itself: the merchant injects a StorageAdapter
 * (via `createSenly({ storage })`) backed by their own bucket — S3, Cloudflare
 * R2, MinIO, Backblaze, etc. Senly stores only the object key + metadata (the
 * `benefit_files` row); the bytes live in the merchant's bucket and are served
 * to entitled customers through a SHORT-LIVED SIGNED URL, so the (up to ~10GB)
 * payload never transits the Senly process.
 *
 * This mirrors the injection model of the database and redis adapters: an
 * interface here, a shipped S3-compatible implementation, and an in-memory fake
 * for tests.
 */

export interface StoragePutInput {
	/** Object key within the bucket (opaque to Senly; stored in benefit_files). */
	key: string;
	/** File contents. A stream is preferred for large objects. */
	body: Uint8Array | Uint8Array | ReadableStream;
	/** MIME type, echoed on download responses when the backend supports it. */
	contentType?: string;
	/** Byte length when known (some backends require it for streamed bodies). */
	contentLength?: number;
}

export interface StorageSignedUrlOptions {
	/**
	 * URL lifetime in seconds. Kept short by default (secure-by-default): a leaked
	 * link expires quickly. Callers pass the download TTL (≈300s).
	 */
	expiresInSeconds?: number;
	/**
	 * Filename to force on download (Content-Disposition), so the customer gets a
	 * sensibly-named file rather than the opaque storage key.
	 */
	downloadFilename?: string;
}

export interface StorageAdapter {
	/** Upload (or overwrite) an object. */
	put(input: StoragePutInput): Promise<void>;
	/**
	 * Produce a time-limited, capability-bearing URL the customer can GET to
	 * download the object directly from the backend. MUST expire.
	 */
	getSignedUrl(key: string, options?: StorageSignedUrlOptions): Promise<string>;
	/** Remove an object (best-effort cleanup when a benefit file is deleted). */
	delete(key: string): Promise<void>;
}
