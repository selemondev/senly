import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Ingestion } from "@senlys/ingestion";
import { S3Strategy } from "@senlys/ingestion/s3";

import { billing } from "./billing";

const s3Client = new S3Client({ region: process.env.AWS_REGION });

const uploads = Ingestion({ billing })
	.strategy(new S3Strategy(s3Client))
	.ingest("s3.upload");

export async function uploadReport(userId: string, body: string) {
	const s3 = uploads.client({ externalCustomerId: userId });
	await s3.send(
		new PutObjectCommand({
			Bucket: process.env.AWS_BUCKET_NAME,
			Key: `reports/${userId}.json`,
			Body: body,
			ContentType: "application/json",
		}),
	);
}
