export interface StoragePutInput {
	key: string;
	/** Object bytes; a stream suits large objects. */
	body: Uint8Array | Uint8Array | ReadableStream;
	contentType?: string;
	/** Byte length, when known. */
	contentLength?: number;
}

export interface StorageSignedUrlOptions {
	/** URL lifetime in seconds. */
	expiresInSeconds?: number;
	/** Filename the download is saved as, instead of the storage key. */
	downloadFilename?: string;
}

export interface StorageAdapter {
	put(input: StoragePutInput): Promise<void>;
	/** Returns an expiring URL the customer downloads the object from. */
	getSignedUrl(key: string, options?: StorageSignedUrlOptions): Promise<string>;
	/** Deletes the object when its benefit file is deleted. */
	delete(key: string): Promise<void>;
	/** Loads what the adapter needs before first use. Startup waits for it, so a missing package fails at startup. */
	preload?(): Promise<void>;
}
