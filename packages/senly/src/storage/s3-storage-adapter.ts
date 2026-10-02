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
	bucket: string;
	/** The region your S3-compatible provider expects. */
	region: string;
	/** For S3-compatible providers such as R2, MinIO or B2; omit for AWS S3. */
	endpoint?: string;
	/** Required by MinIO and some self-hosted gateways. */
	forcePathStyle?: boolean;
	/** Omit to let the AWS SDK resolve credentials from the ambient provider chain. */
	credentials?: {
		accessKeyId: string;
		secretAccessKey: string;
		sessionToken?: string;
	};
	/** Namespaces objects in a shared bucket, e.g. "benefits/". */
	keyPrefix?: string;
	client?: S3Client;
}

/** Downloads are short-lived presigned GET URLs, so files stream straight from the bucket. */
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
				// A friendly download filename instead of the opaque key.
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
