import {
	DeleteObjectCommand,
	GetObjectCommand,
	PutObjectCommand,
	S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import type {
	StorageAdapter,
	StoragePutInput,
	StorageSignedUrlOptions,
} from "@/core/types/storage";

const DEFAULT_EXPIRES_SECONDS = 300;

export interface S3StorageConfig {
	/** Bucket that holds benefit files. */
	bucket: string;
	/** AWS region (or the region your S3-compatible provider expects). */
	region: string;
	/**
	 * Custom endpoint for S3-compatible providers — Cloudflare R2, MinIO,
	 * Backblaze B2, etc. Omit for AWS S3 itself.
	 */
	endpoint?: string;
	/**
	 * Force path-style addressing (`endpoint/bucket/key` rather than
	 * `bucket.endpoint/key`). Required by MinIO and some self-hosted gateways.
	 */
	forcePathStyle?: boolean;
	/**
	 * Static credentials. Optional — omit to let the AWS SDK resolve credentials
	 * from the ambient provider chain (env, IAM role, profile).
	 */
	credentials?: {
		accessKeyId: string;
		secretAccessKey: string;
		sessionToken?: string;
	};
	/** Optional key prefix, e.g. "benefits/" — namespaces objects in a shared bucket. */
	keyPrefix?: string;
	/** Injectable client for tests; defaults to a real S3Client from the config. */
	client?: S3Client;
}

/**
 * S3-compatible StorageAdapter (AWS S3, Cloudflare R2, MinIO, Backblaze B2).
 *
 * Uploads objects to the merchant's bucket and serves downloads as short-lived
 * PRESIGNED GET URLs, so the (up to ~10GB) file streams directly from the
 * bucket to the customer and never transits Senly. Presigning is a local signing
 * operation — no round-trip to the provider — so `getSignedUrl` is cheap.
 */
export const s3StorageAdapter = (config: S3StorageConfig): StorageAdapter => {
	if (!config.bucket) {
		throw new Error("s3StorageAdapter: `bucket` is required");
	}
	const client =
		config.client ??
		new S3Client({
			region: config.region,
			endpoint: config.endpoint,
			forcePathStyle: config.forcePathStyle,
			credentials: config.credentials,
		});

	const prefix = config.keyPrefix ?? "";
	const fullKey = (key: string): string => `${prefix}${key}`;

	return {
		async put(input: StoragePutInput): Promise<void> {
			await client.send(
				new PutObjectCommand({
					Bucket: config.bucket,
					Key: fullKey(input.key),
					Body: input.body as Uint8Array | Uint8Array | ReadableStream,
					ContentType: input.contentType,
					ContentLength: input.contentLength,
				}),
			);
		},

		async getSignedUrl(
			key: string,
			options?: StorageSignedUrlOptions,
		): Promise<string> {
			const command = new GetObjectCommand({
				Bucket: config.bucket,
				Key: fullKey(key),
				// Force a friendly download filename rather than the opaque key.
				ResponseContentDisposition: options?.downloadFilename
					? `attachment; filename="${options.downloadFilename.replace(/"/g, "")}"`
					: undefined,
			});
			return getSignedUrl(client, command, {
				expiresIn: options?.expiresInSeconds ?? DEFAULT_EXPIRES_SECONDS,
			});
		},

		async delete(key: string): Promise<void> {
			await client.send(
				new DeleteObjectCommand({
					Bucket: config.bucket,
					Key: fullKey(key),
				}),
			);
		},
	};
};
