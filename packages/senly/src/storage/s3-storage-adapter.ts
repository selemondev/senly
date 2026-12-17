import { Readable } from "node:stream";

import type * as S3Module from "@aws-sdk/client-s3";
import type { S3Client } from "@aws-sdk/client-s3";
import type * as S3PresignerModule from "@aws-sdk/s3-request-presigner";

import type {
	StorageAdapter,
	StoragePutInput,
	StorageSignedUrlOptions,
} from "@/core/types/storage";

import { importOptionalPackage, importPeer } from "../utils/optional-package";

const DEFAULT_EXPIRES_SECONDS = 300;

const PURPOSE = "S3 storage";

const loadS3 = () =>
	importOptionalPackage("@aws-sdk/client-s3", PURPOSE, () =>
		importPeer<typeof S3Module>("@aws-sdk/client-s3"),
	);

const loadPresigner = () =>
	importOptionalPackage("@aws-sdk/s3-request-presigner", PURPOSE, () =>
		importPeer<typeof S3PresignerModule>("@aws-sdk/s3-request-presigner"),
	);

/** STRUCTURAL: an `S3Client` from `@aws-sdk/client-s3`, typed by shape so the SDK stays an optional package in declarations. */
export interface S3ClientLike {
	send: (...args: never[]) => unknown;
}

export interface S3StorageConfig {
	bucket: string;
	region: string;
	/** Endpoint for S3-compatible providers such as R2, MinIO or B2; omit for AWS S3. */
	endpoint?: string;
	/** Path-style URLs, required by MinIO and some self-hosted gateways. */
	forcePathStyle?: boolean;
	/** Static credentials; omit to use the AWS SDK default credential chain. */
	credentials?: {
		accessKeyId: string;
		secretAccessKey: string;
		sessionToken?: string;
	};
	keyPrefix?: string;
	client?: S3ClientLike;
}

/** Storage adapter for S3 and S3-compatible buckets, serving downloads through presigned GET URLs. */
export const s3StorageAdapter = (config: S3StorageConfig): StorageAdapter => {
	if (!config.bucket) {
		throw new Error("s3StorageAdapter: `bucket` is required");
	}

	// Trade-off: the SDK loads on first use so apps that never touch storage need no AWS packages.
	// SAFETY: the caller passes an `S3Client`, which `S3ClientLike` describes.
	let client = config.client as S3Client | undefined;
	const getClient = async (): Promise<S3Client> => {
		if (client) return client;
		const { S3Client: Client } = await loadS3();
		client = new Client({
			region: config.region,
			endpoint: config.endpoint,
			forcePathStyle: config.forcePathStyle,
			credentials: config.credentials,
		});
		return client;
	};

	const prefix = config.keyPrefix ?? "";
	const fullKey = (key: string): string => `${prefix}${key}`;

	return {
		async preload(): Promise<void> {
			await Promise.all([loadS3(), loadPresigner()]);
		},

		async put(input: StoragePutInput): Promise<void> {
			const { PutObjectCommand } = await loadS3();
			await (
				await getClient()
			).send(
				new PutObjectCommand({
					Bucket: config.bucket,
					Key: fullKey(input.key),
					Body:
						input.body instanceof Uint8Array
							? input.body
							: Readable.from(input.body),
					ContentType: input.contentType,
					ContentLength: input.contentLength,
				}),
			);
		},

		async getSignedUrl(
			key: string,
			options?: StorageSignedUrlOptions,
		): Promise<string> {
			const { GetObjectCommand } = await loadS3();
			const { getSignedUrl } = await loadPresigner();
			const command = new GetObjectCommand({
				Bucket: config.bucket,
				Key: fullKey(key),
				ResponseContentDisposition: options?.downloadFilename
					? `attachment; filename="${options.downloadFilename.replace(/"/g, "")}"`
					: undefined,
			});
			return getSignedUrl(await getClient(), command, {
				expiresIn: options?.expiresInSeconds ?? DEFAULT_EXPIRES_SECONDS,
			});
		},

		async delete(key: string): Promise<void> {
			const { DeleteObjectCommand } = await loadS3();
			await (
				await getClient()
			).send(
				new DeleteObjectCommand({
					Bucket: config.bucket,
					Key: fullKey(key),
				}),
			);
		},
	};
};
