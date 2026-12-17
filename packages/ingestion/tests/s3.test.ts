import { Readable } from "node:stream";

import {
	GetObjectCommand,
	PutObjectCommand,
	S3Client,
} from "@aws-sdk/client-s3";
import { expect, test } from "vitest";

import { Ingestion } from "../src/index";
import { S3Strategy } from "../src/strategies/s3";
import { fakeBilling } from "./fake-billing";

const s3Client = () =>
	new S3Client({
		region: "us-east-1",
		credentials: { accessKeyId: "test", secretAccessKey: "test" },
		requestHandler: {
			handle: async () => ({
				response: {
					statusCode: 200,
					headers: {},
					body: Readable.from([]),
				},
			}),
		},
	});

test("sends the bytes of each upload and leaves the original client untracked", async () => {
	const fake = fakeBilling();
	const ingestion = Ingestion({ billing: fake.billing });
	const original = s3Client();
	const s3 = ingestion
		.strategy(new S3Strategy(original))
		.ingest("s3.upload")
		.client({ externalCustomerId: "user_123" });

	await s3.send(
		new PutObjectCommand({
			Bucket: "reports",
			Key: "user_123.json",
			Body: JSON.stringify({ rows: 2048 }),
			ContentType: "application/json",
		}),
	);
	await s3.send(
		new GetObjectCommand({ Bucket: "reports", Key: "user_123.json" }),
	);
	await original.send(
		new PutObjectCommand({
			Bucket: "reports",
			Key: "other.json",
			Body: "untracked",
		}),
	);
	await ingestion.close();

	expect(fake.events().map((event) => event.properties)).toEqual([
		{
			bucket: "reports",
			key: "user_123.json",
			content_type: "application/json",
			bytes: 13,
			device: "default",
			strategy: "s3",
		},
	]);
});
