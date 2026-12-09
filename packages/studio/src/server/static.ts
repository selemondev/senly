import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";

import { REFERENCE_APP_BASE } from "../lanes/reference/contract";
import { studioPackageDir } from "./package-dir";

export const REFERENCE_BUILD_COMMAND =
	"bun run --cwd packages/studio/reference build:reference";

const INDEX = "index.html";

export type StaticAsset = {
	status: number;
	headers: Record<string, string>;
	body: string | Uint8Array;
};

export type StaticAssets = {
	root: string;
	serve(pathname: string): Promise<StaticAsset>;
};

export type ReferenceAssets = StaticAssets;

export const defaultReferenceRoot = (): string =>
	join(studioPackageDir(), "reference", "dist");

const CONTENT_TYPES = new Map<string, string>([
	[".css", "text/css; charset=utf-8"],
	[".html", "text/html; charset=utf-8"],
	[".ico", "image/x-icon"],
	[".jpeg", "image/jpeg"],
	[".jpg", "image/jpeg"],
	[".js", "text/javascript; charset=utf-8"],
	[".json", "application/json; charset=utf-8"],
	[".map", "application/json; charset=utf-8"],
	[".mjs", "text/javascript; charset=utf-8"],
	[".png", "image/png"],
	[".svg", "image/svg+xml"],
	[".txt", "text/plain; charset=utf-8"],
	[".wasm", "application/wasm"],
	[".webp", "image/webp"],
	[".woff", "font/woff"],
	[".woff2", "font/woff2"],
	[".yaml", "text/yaml; charset=utf-8"],
]);

export const textAsset = (status: number, body: string): StaticAsset => ({
	status,
	headers: {
		"content-type": "text/plain; charset=utf-8",
		"content-length": String(Buffer.byteLength(body)),
		"cache-control": "no-store",
	},
	body,
});

const decodePath = (raw: string): string | null => {
	try {
		const decoded = decodeURIComponent(raw);
		return decoded.includes("\0") ? null : decoded;
	} catch {
		return null;
	}
};

const resolveInRoot = (root: string, target: string): string | null => {
	const file = resolve(root, target);
	if (file !== root && !file.startsWith(root + sep)) return null;
	return file;
};

const readAsset = async (file: string): Promise<Uint8Array | null> => {
	try {
		return await readFile(file);
	} catch {
		return null;
	}
};

const hit = (
	file: string,
	body: Uint8Array,
	transformHtml: ((html: string) => string) | undefined,
): StaticAsset => {
	const extension = extname(file).toLowerCase();
	const html = extension === ".html";
	const sent =
		html && transformHtml !== undefined
			? new TextEncoder().encode(transformHtml(new TextDecoder().decode(body)))
			: body;
	return {
		status: 200,
		headers: {
			"content-type":
				CONTENT_TYPES.get(extension) ?? "application/octet-stream",
			"content-length": String(sent.byteLength),
			"cache-control": html
				? "no-store"
				: file.includes(`${sep}assets${sep}`)
					? "public, max-age=31536000, immutable"
					: "no-cache",
		},
		body: sent,
	};
};

export const createStaticAssets = (input: {
	root: string;
	base: string;
	missing: (context: { root: string; target: string }) => StaticAsset;
	transformHtml?: ((html: string) => string) | undefined;
}): StaticAssets => {
	const root = resolve(input.root);
	const indexFile = join(root, INDEX);

	const serve = async (pathname: string): Promise<StaticAsset> => {
		if (input.base !== "" && pathname === input.base) {
			return {
				status: 308,
				headers: {
					location: `${input.base}/`,
					"content-length": "0",
				},
				body: "",
			};
		}

		const requested = decodePath(pathname.slice(input.base.length + 1));
		if (requested === null) return textAsset(400, "malformed asset path");

		const target = requested === "" ? INDEX : requested;
		const file = resolveInRoot(root, target);
		if (file === null) {
			return textAsset(403, "that path resolves outside the bundle.");
		}

		if (!existsSync(indexFile)) return input.missing({ root, target });

		const body = await readAsset(file);
		if (body !== null) return hit(file, body, input.transformHtml);

		if (extname(target) !== "")
			return textAsset(404, `no such asset: ${target}`);

		const index = await readAsset(indexFile);
		if (index === null) return input.missing({ root, target });
		return hit(indexFile, index, input.transformHtml);
	};

	return { root, serve };
};

export const createReferenceAssets = (input?: {
	root?: string | undefined;
}): ReferenceAssets =>
	createStaticAssets({
		root: input?.root ?? defaultReferenceRoot(),
		base: REFERENCE_APP_BASE,
		missing: ({ root }) =>
			textAsset(
				503,
				[
					"The Senly Studio API Reference has not been built.",
					`Expected the bundle at ${root}.`,
					`Build it with: ${REFERENCE_BUILD_COMMAND}`,
				].join("\n"),
			),
	});
