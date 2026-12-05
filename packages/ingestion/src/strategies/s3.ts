import type { S3Client } from "@aws-sdk/client-s3";

import type { IngestionStrategy, JsonValue, StrategyContext } from "../types";
import { sendSplit } from "./delta-time";

const UPLOAD_COMMANDS = new Set(["PutObjectCommand", "UploadPartCommand"]);

type UploadInput = { Bucket?: string; Key?: string; ContentType?: string };

/** Wraps an AWS SDK v3 `S3Client` and sends the `bytes` of every `PutObject` and `UploadPart` request that succeeds. */
export class S3Strategy implements IngestionStrategy<S3Client> {
	readonly name = "s3";
	readonly #client: S3Client;

	constructor(client: S3Client) {
		this.#client = client;
	}

	client(context: StrategyContext): S3Client {
		const source = this.#client;
		const tracked: S3Client = Object.assign(
			Object.create(Object.getPrototypeOf(source)),
			source,
			{ handlers: undefined, middlewareStack: source.middlewareStack.clone() },
		);
		tracked.middlewareStack.add(
			(next, handlerContext) => async (args) => {
				const result = await next(args);
				if (!UPLOAD_COMMANDS.has(handlerContext.commandName ?? ""))
					return result;
				const { request } = args;
				let headers: Record<string, string | undefined> = {};
				if (
					request instanceof Object &&
					"headers" in request &&
					request.headers instanceof Object
				) {
					// SAFETY: Smithy HTTP requests keep header values as strings.
					headers = request.headers as Record<string, string | undefined>;
				}
				const bytes = Number.parseInt(headers["content-length"] ?? "0", 10);
				if (!(bytes > 0)) return result;
				// SAFETY: both upload commands take Bucket, Key and ContentType as optional strings.
				const input = args.input as UploadInput;
				const properties: Record<string, JsonValue> = {};
				if (input.Bucket) properties.bucket = input.Bucket;
				if (input.Key) properties.key = input.Key;
				if (input.ContentType) properties.content_type = input.ContentType;
				sendSplit(context, this.name, "bytes", bytes, properties);
				return result;
			},
			{ step: "deserialize", priority: "high", name: "senlyIngestionS3" },
		);
		return tracked;
	}
}
