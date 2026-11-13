import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	CLOUDFLARED_ASSETS,
	CLOUDFLARED_VERSION,
	downloadCloudflared,
} from "@/core/plugins/tunnel/cloudflared";

const dirs: string[] = [];

const sandbox = async () => {
	const dir = join(
		tmpdir(),
		`senly-cloudflared-download-${process.pid}-${Math.random().toString(36).slice(2)}`,
	);
	await mkdir(dir, { recursive: true });
	dirs.push(dir);
	return dir;
};

afterEach(async () => {
	await Promise.all(
		dirs
			.splice(0)
			.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})),
	);
});

const sha256 = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");

const respond = (bytes: Uint8Array, init?: ResponseInit) =>
	Promise.resolve(new Response(bytes as BodyInit, init));

describe("cloudflared pinned release", () => {
	it("pins a dated release and a SHA-256 for every supported platform", () => {
		expect(CLOUDFLARED_VERSION).toMatch(/^\d{4}\.\d+\.\d+$/);
		const platforms = Object.keys(CLOUDFLARED_ASSETS);
		expect(platforms).toEqual(
			expect.arrayContaining([
				"linux-x64",
				"linux-arm64",
				"linux-arm",
				"darwin-x64",
				"darwin-arm64",
				"win32-x64",
				"win32-ia32",
			]),
		);
		for (const asset of Object.values(CLOUDFLARED_ASSETS)) {
			expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
			expect(asset.name).toMatch(/^cloudflared-/);
		}
	});
});

describe("cloudflared download", () => {
	it("downloads the pinned release asset, not the latest release", async () => {
		const dir = await sandbox();
		const body = new TextEncoder().encode("#!/bin/sh\nexit 0\n");
		const urls: string[] = [];

		await downloadCloudflared(join(dir, "cloudflared"), {
			asset: { name: "cloudflared-linux-amd64", sha256: sha256(body) },
			fetch: (url) => {
				urls.push(String(url));
				return respond(body);
			},
		});

		expect(urls).toEqual([
			`https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/cloudflared-linux-amd64`,
		]);
	});

	it("installs an executable binary when the checksum matches", async () => {
		const dir = await sandbox();
		const body = new TextEncoder().encode("#!/bin/sh\nexit 0\n");
		const destination = join(dir, "bin", "cloudflared");

		await downloadCloudflared(destination, {
			asset: { name: "cloudflared-linux-amd64", sha256: sha256(body) },
			fetch: () => respond(body),
		});

		expect(new Uint8Array(await readFile(destination))).toEqual(body);
		expect((await stat(destination)).mode & 0o777).toBe(0o700);
	});

	it("refuses a download whose SHA-256 differs and leaves no binary behind", async () => {
		const dir = await sandbox();
		const destination = join(dir, "bin", "cloudflared");

		await expect(
			downloadCloudflared(destination, {
				asset: { name: "cloudflared-linux-amd64", sha256: "0".repeat(64) },
				fetch: () => respond(new TextEncoder().encode("tampered")),
			}),
		).rejects.toThrow(/SHA-256 mismatch/);

		await expect(stat(destination)).rejects.toThrow(/ENOENT/);
		await expect(stat(`${destination}.download`)).rejects.toThrow(/ENOENT/);
	});

	it("rejects a failed response", async () => {
		const dir = await sandbox();
		await expect(
			downloadCloudflared(join(dir, "cloudflared"), {
				asset: { name: "cloudflared-linux-amd64", sha256: "0".repeat(64) },
				fetch: () => respond(new Uint8Array(), { status: 404 }),
			}),
		).rejects.toThrow(/\(404\)/);
	});

	it("extracts the binary from a macOS archive after verifying the archive", async () => {
		const dir = await sandbox();
		const staging = join(dir, "staging");
		await mkdir(staging, { recursive: true });
		await writeFile(join(staging, "cloudflared"), "#!/bin/sh\nexit 0\n");
		const archive = join(dir, "cloudflared-darwin-arm64.tgz");
		const packed = spawnSync("tar", [
			"-czf",
			archive,
			"-C",
			staging,
			"cloudflared",
		]);
		expect(packed.status).toBe(0);
		const bytes = new Uint8Array(await readFile(archive));
		const destination = join(dir, "bin", "cloudflared");

		await downloadCloudflared(destination, {
			asset: { name: "cloudflared-darwin-arm64.tgz", sha256: sha256(bytes) },
			fetch: () => respond(bytes),
		});

		expect(await readFile(destination, "utf8")).toBe("#!/bin/sh\nexit 0\n");
		expect((await stat(destination)).mode & 0o777).toBe(0o700);
	});
});
