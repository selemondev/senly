// File bytes live in the merchant's bucket and reach customers through short-lived signed URLs, never through Senly.

export interface StoragePutInput {
	key: string;
	/** A stream is preferred for large objects. */
	body: Uint8Array | Uint8Array | ReadableStream;
	contentType?: string;
	/** Byte length when known (some backends require it for streamed bodies). */
	contentLength?: number;
}

export interface StorageSignedUrlOptions {
	/** URL lifetime in seconds, kept short so a leaked link expires quickly. */
	expiresInSeconds?: number;
	/** Filename forced on download (Content-Disposition) instead of the opaque storage key. */
	downloadFilename?: string;
}

export interface StorageAdapter {
	put(input: StoragePutInput): Promise<void>;
	/** A time-limited URL the customer can GET to download the object directly from the backend; it MUST expire. */
	getSignedUrl(key: string, options?: StorageSignedUrlOptions): Promise<string>;
	/** Best-effort cleanup when a benefit file is deleted. */
	delete(key: string): Promise<void>;
}
