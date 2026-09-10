/**
 * Static hosting for the reference SPA's built bundle.
 *
 * The connector serves the bundle itself so the API Reference needs no second
 * server and no second pairing step: it is loaded from the same origin the
 * data lanes answer on, which is also what keeps it inside the guard's origin
 * allowlist.
 *
 * These asset routes are deliberately UNAUTHENTICATED. A browser fetching
 * `<script src>` or a stylesheet cannot attach `x-studio-token`, so a token
 * check here would only mean "the reference never loads". Nothing here is
 * sensitive — it is the same public bundle every install ships. The token
 * guard stays where the data is, on `/api/studio/**`, and that is what
 * actually gates access to the instance.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { REFERENCE_APP_BASE } from "../lanes/reference/contract";

/** The command that produces the bundle this module serves. */
export const REFERENCE_BUILD_COMMAND =
	"bun run --cwd packages/studio/reference build:reference";

const INDEX = "index.html";

export type StaticAsset = {
	status: number;
	headers: Record<string, string>;
	body: string | Uint8Array;
};

export type ReferenceAssets = {
	/** Absolute path of the bundle root this instance serves from. */
	root: string;
	/**
	 * Answer a request under {@link REFERENCE_APP_BASE}. Never throws: every
	 * failure — traversal, a missing file, an unbuilt bundle — comes back as a
	 * response.
	 */
	serve(pathname: string): Promise<StaticAsset>;
};

/**
 * `packages/studio/reference/dist`, resolved relative to THIS module rather
 * than the cwd: the connector is launched from the user's project directory,
 * which is never where studio's own bundle lives.
 */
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

const text = (status: number, body: string): StaticAsset => ({
	status,
	headers: {
		"content-type": "text/plain; charset=utf-8",
		"content-length": String(Buffer.byteLength(body)),
		"cache-control": "no-store",
	},
	body,
});

const missingBuild = (root: string): StaticAsset =>
	text(
		503,
		[
			"The Senly Studio API Reference has not been built.",
			`Expected the bundle at ${root}.`,
			`Build it with: ${REFERENCE_BUILD_COMMAND}`,
		].join("\n"),
	);

const decodePath = (raw: string): string | null => {
	try {
		const decoded = decodeURIComponent(raw);
		// A NUL truncates the path for the syscall but not for the check
		// above it; refuse rather than guess what the caller meant.
		return decoded.includes("\0") ? null : decoded;
	} catch {
		return null;
	}
};

/**
 * Resolve `target` inside `root`, or `null` when it escapes. The URL parser
 * already collapses literal `..` segments, so what this catches is the
 * percent-encoded form (`%2e%2e%2f`) and absolute paths smuggled through a
 * doubled slash.
 */
const resolveInRoot = (root: string, target: string): string | null => {
	const file = resolve(root, target);
	if (file !== root && !file.startsWith(root + sep)) return null;
	return file;
};

const readAsset = async (file: string): Promise<Uint8Array | null> => {
	try {
		return await readFile(file);
	} catch {
		// ENOENT for a miss, EISDIR for a directory request: both are "no
		// asset here", and the caller decides whether that means 404 or the
		// SPA fallback.
		return null;
	}
};

const assetHeaders = (
	file: string,
	body: Uint8Array,
): Record<string, string> => {
	const extension = extname(file).toLowerCase();
	const html = extension === ".html";
	return {
		"content-type": CONTENT_TYPES[extension] ?? "application/octet-stream",
		"content-length": String(body.byteLength),
		// Vite fingerprints everything under assets/, so those are immutable;
		// the entry html must never be cached or a rebuilt bundle keeps
		// pointing at deleted chunks.
		"cache-control": html
			? "no-store"
			: file.includes(`${sep}assets${sep}`)
				? "public, max-age=31536000, immutable"
				: "no-cache",
	};
};

export const createReferenceAssets = (input?: {
	/** Bundle root; defaults to {@link defaultReferenceRoot}. */
	root?: string | undefined;
}): ReferenceAssets => {
	const root = resolve(input?.root ?? defaultReferenceRoot());
	const indexFile = join(root, INDEX);

	const serve = async (pathname: string): Promise<StaticAsset> => {
		if (pathname === REFERENCE_APP_BASE) {
			// Without the trailing slash the browser resolves the document's
			// own relative urls one level up, and every asset 404s.
			return {
				status: 308,
				headers: {
					location: `${REFERENCE_APP_BASE}/`,
					"content-length": "0",
				},
				body: "",
			};
		}

		const requested = decodePath(pathname.slice(REFERENCE_APP_BASE.length + 1));
		if (requested === null) return text(400, "malformed asset path");

		const target = requested === "" ? INDEX : requested;
		const file = resolveInRoot(root, target);
		if (file === null) {
			return text(403, "that path resolves outside the reference bundle.");
		}

		// Checked per request, not once at startup: the bundle may well be
		// built while this connector is already running.
		if (!existsSync(indexFile)) return missingBuild(root);

		const body = await readAsset(file);
		if (body !== null)
			return { status: 200, headers: assetHeaders(file, body), body };

		// A request that names a file type asked for that file; answering the
		// SPA's html would only be a mime error further down. Extensionless
		// paths are client routes, and those belong to the SPA.
		if (extname(target) !== "") return text(404, `no such asset: ${target}`);

		const index = await readAsset(indexFile);
		if (index === null) return missingBuild(root);
		return {
			status: 200,
			headers: assetHeaders(indexFile, index),
			body: index,
		};
	};

	return { root, serve };
};
