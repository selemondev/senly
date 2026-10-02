// Asset routes are unauthenticated on purpose: a browser cannot attach `x-studio-token` to
// a script or stylesheet fetch, and the guard on `/api/studio/**` still gates instance data.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { REFERENCE_APP_BASE } from "../lanes/reference/contract";

export const REFERENCE_BUILD_COMMAND =
	"bun run --cwd packages/studio/reference build:reference";

const INDEX = "index.html";

export type StaticAsset = {
	status: number;
	headers: Record<string, string>;
	body: string | Uint8Array;
};

export type StaticAssets = {
	/** Absolute path of the bundle root this mount serves from. */
	root: string;
	/** Never throws: traversal, missing files and an unbuilt bundle all come back as responses. */
	serve(pathname: string): Promise<StaticAsset>;
};

export type ReferenceAssets = StaticAssets;

/** Resolved from this module, not the cwd, because the connector runs from the user's project. */
export const defaultReferenceRoot = (): string =>
	resolve(fileURLToPath(new URL("../../reference/dist", import.meta.url)));

const CONTENT_TYPES: Record<string, string> = {
	".css": "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".ico": "image/x-icon",
	".jpeg": "image/jpeg",
	".jpg": "image/jpeg",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".png": "image/png",
	".svg": "image/svg+xml",
	".txt": "text/plain; charset=utf-8",
	".wasm": "application/wasm",
	".webp": "image/webp",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".yaml": "text/yaml; charset=utf-8",
};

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
		// A NUL truncates the path for the syscall but not for the containment check, so refuse it.
		return decoded.includes("\0") ? null : decoded;
	} catch {
		return null;
	}
};

// The URL parser already collapses literal `..`, so this catches encoded `%2e%2e%2f` and absolute paths from a doubled slash.
const resolveInRoot = (root: string, target: string): string | null => {
	const file = resolve(root, target);
	if (file !== root && !file.startsWith(root + sep)) return null;
	return file;
};

const readAsset = async (file: string): Promise<Uint8Array | null> => {
	try {
		return await readFile(file);
	} catch {
		// ENOENT and EISDIR both mean no asset; the caller picks 404 or the SPA fallback.
		return null;
	}
};

// Html is transformed before measuring, so `content-length` matches what is sent.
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
			"content-type": CONTENT_TYPES[extension] ?? "application/octet-stream",
			"content-length": String(sent.byteLength),
			// Vite fingerprints assets/, so they are immutable; the entry html must never be cached or a rebuild points at deleted chunks.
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
	/** Url prefix this mount answers under; `""` for the server root. */
	base: string;
	/** Answer for a request that arrives before the bundle was built. */
	missing: (context: { root: string; target: string }) => StaticAsset;
	/** Rewrites html bodies before they are measured and sent. */
	transformHtml?: ((html: string) => string) | undefined;
}): StaticAssets => {
	const root = resolve(input.root);
	const indexFile = join(root, INDEX);

	const serve = async (pathname: string): Promise<StaticAsset> => {
		if (input.base !== "" && pathname === input.base) {
			// Without the trailing slash the browser resolves relative urls one level up and every asset 404s.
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

		// Checked per request because the bundle may be built while the connector runs.
		if (!existsSync(indexFile)) return input.missing({ root, target });

		const body = await readAsset(file);
		if (body !== null) return hit(file, body, input.transformHtml);

		// A path with an extension asked for a file, so html would only cause a mime error; extensionless paths are SPA routes.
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
