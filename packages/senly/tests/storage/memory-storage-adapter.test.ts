import { describe, expect, it } from "vitest";

import { memoryStorageAdapter } from "@/core/storage/memory-storage-adapter";

describe("memoryStorageAdapter (StorageAdapter contract)", () => {
	it("stores and reads back an object", async () => {
		const storage = memoryStorageAdapter();
		await storage.put({ key: "assets/pack.zip", body: Buffer.from("hello") });
		expect(storage.read("assets/pack.zip")?.toString()).toBe("hello");
		expect(storage.size()).toBe(1);
	});

	it("mints a signed URL that carries the TTL and download filename", async () => {
		const storage = memoryStorageAdapter();
		await storage.put({ key: "f.bin", body: new Uint8Array([1, 2, 3]) });
		const url = await storage.getSignedUrl("f.bin", {
			expiresInSeconds: 60,
			downloadFilename: "report.bin",
		});
		expect(url).toContain("memory://f.bin");
		expect(url).toContain("ttl=60");
		expect(url).toContain("filename=report.bin");
	});

	it("defaults to a short TTL when none is given", async () => {
		const storage = memoryStorageAdapter();
		await storage.put({ key: "k", body: Buffer.from("x") });
		const url = await storage.getSignedUrl("k");
		expect(url).toContain("ttl=300");
	});

	it("refuses to sign a URL for a missing object", async () => {
		const storage = memoryStorageAdapter();
		await expect(storage.getSignedUrl("nope")).rejects.toThrow();
	});

	it("deletes an object", async () => {
		const storage = memoryStorageAdapter();
		await storage.put({ key: "k", body: Buffer.from("x") });
		await storage.delete("k");
		expect(storage.read("k")).toBeUndefined();
		expect(storage.size()).toBe(0);
	});
});
