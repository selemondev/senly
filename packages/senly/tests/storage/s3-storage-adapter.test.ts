import { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";

import { s3StorageAdapter } from "@/core/storage/s3-storage-adapter";

const client = new S3Client({
	region: "us-east-1",
	credentials: { accessKeyId: "AKIATESTTESTTEST", secretAccessKey: "secret" },
});

describe("s3StorageAdapter", () => {
	it("requires a bucket", () => {
		expect(() =>
			s3StorageAdapter({ bucket: "", region: "us-east-1" }),
		).toThrow();
	});

	it("presigns a GET url for the object, with expiry", async () => {
		const storage = s3StorageAdapter({
			bucket: "my-bucket",
			region: "us-east-1",
			client,
		});
		const url = await storage.getSignedUrl("assets/pack.zip", {
			expiresInSeconds: 120,
		});
		expect(url).toContain("my-bucket");
		expect(url).toContain("assets/pack.zip");
		expect(url).toContain("X-Amz-Signature=");
		expect(url).toContain("X-Amz-Expires=120");
	});

	it("applies the keyPrefix to the signed object path", async () => {
		const storage = s3StorageAdapter({
			bucket: "my-bucket",
			region: "us-east-1",
			keyPrefix: "benefits/",
			client,
		});
		const url = await storage.getSignedUrl("f.bin");
		expect(url).toContain("benefits/f.bin");
		expect(url).toContain("X-Amz-Expires=300");
	});

	it("sets a download filename via content-disposition", async () => {
		const storage = s3StorageAdapter({
			bucket: "b",
			region: "us-east-1",
			client,
		});
		const url = await storage.getSignedUrl("k", {
			downloadFilename: "report.pdf",
		});
		expect(url.toLowerCase()).toContain("response-content-disposition");
		expect(decodeURIComponent(url)).toContain("report.pdf");
	});
});

describe("s3StorageAdapter preload", () => {
	it("loads both AWS SDK packages and resolves", async () => {
		const storage = s3StorageAdapter({ bucket: "b", region: "us-east-1" });
		await expect(storage.preload?.()).resolves.toBeUndefined();
	});
});
