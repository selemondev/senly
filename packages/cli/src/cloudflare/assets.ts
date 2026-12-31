import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";

import { blake3 } from "@noble/hashes/blake3.js";
import * as z from "zod";

import { DeploymentError, type CloudflareApi } from "./api";

const types = new Map(
	Object.entries({
		html: "text/html; charset=utf-8",
		css: "text/css",
		js: "text/javascript",
		woff2: "font/woff2",
		svg: "image/svg+xml",
		png: "image/png",
		json: "application/json",
		wasm: "application/wasm",
		ico: "image/x-icon",
	}),
);

export async function studioAssets(cwd: string, production: boolean) {
	let root: string;
	try {
		root = dirname(
			createRequire(join(cwd, "package.json")).resolve(
				"@senly/studio/package.json",
			),
		);
	} catch {
		throw new DeploymentError(
			"Install @senly/studio in the billing project before deploying Studio.",
		);
	}
	const manifest: Record<string, { hash: string; size: number }> = {};
	const files = new Map<string, File>();
	for (const [folder, prefix] of [
		["ui", ""],
		["reference", "/reference"],
	] as const) {
		const dist = join(root, folder, "dist");
		const entries = await readdir(join(dist, "assets"), {
			withFileTypes: true,
			recursive: true,
		});
		const paths = [
			"index.html",
			...entries
				.filter((e) => e.isFile())
				.map((e) => join(e.parentPath, e.name).slice(dist.length + 1))
				.sort(),
		];
		for (const path of paths) {
			const extension = extname(path).slice(1);
			const type = types.get(extension);
			if (!type) throw new DeploymentError(`Unsupported Studio asset: ${path}`);
			let data = await readFile(join(dist, path));
			if (path === "index.html") {
				const html = data
					.toString("utf8")
					.replaceAll('"./assets/', '"' + prefix + "/assets/");
				if (!html.includes("<head>"))
					throw new DeploymentError("Invalid Studio index page.");
				data = Buffer.from(
					production
						? html.replace(
								"<head>",
								'<head><meta name="senly-studio" content="production">',
							)
						: html,
				);
			}
			const encoded = data.toString("base64");
			const hash = Buffer.from(blake3(Buffer.from(encoded + extension)))
				.toString("hex")
				.slice(0, 32);
			files.set(hash, new File([encoded], hash, { type }));
			manifest[prefix + "/" + path.replaceAll("\\", "/")] = {
				hash,
				size: data.length,
			};
		}
	}
	return { files, manifest };
}

const token = z.string().min(1);
const session = z.object({ jwt: token, buckets: z.array(z.array(z.string())) });

export async function uploadAssets(
	api: CloudflareApi,
	script: string,
	{ manifest, files }: Awaited<ReturnType<typeof studioAssets>>,
) {
	const response = await api(script + "/assets-upload-session", {
		method: "POST",
		body: JSON.stringify({ manifest }),
	});
	const { jwt, buckets } = session.parse(response.result);
	if (!buckets.length) return jwt;
	let completion: string | undefined;
	for (const bucket of buckets) {
		const form = new FormData();
		for (const hash of bucket) {
			const file = files.get(hash);
			if (!file)
				throw new DeploymentError(
					"Cloudflare requested an unknown Studio asset.",
				);
			form.set(hash, file, hash);
		}
		const uploaded = await api(
			"/workers/assets/upload?base64=true",
			{ method: "POST", body: form },
			jwt,
		);
		completion =
			z.object({ jwt: token.optional() }).parse(uploaded.result).jwt ??
			completion;
	}
	if (!completion)
		throw new DeploymentError(
			"Cloudflare did not confirm the Studio asset upload.",
		);
	return completion;
}
