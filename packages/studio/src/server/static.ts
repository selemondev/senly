/**
 * Static hosting for studio's built bundles: the shell at the server root and
 * the API Reference under `/reference/`.
 *
 * The connector serves them itself so neither needs a second server nor a
 * second pairing step: they load from the same origin the data lanes answer
 * on, which is also what keeps them inside the guard's origin allowlist.
 *
 * These asset routes are deliberately UNAUTHENTICATED. A browser fetching
 * `<script src>` or a stylesheet cannot attach `x-studio-token`, so a token
 * check here would only mean "the UI never loads". Nothing here is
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

export type StaticAssets = {
	/** Absolute path of the bundle root this mount serves from. */
	root: string;
	/**
	 * Answer a request addressed to this mount. Never throws: every failure —
	 * traversal, a missing file, an unbuilt bundle — comes back as a response.
	 */
	serve(pathname: string): Promise<StaticAsset>;
};

/** The mount hosting the reference SPA under {@link REFERENCE_APP_BASE}. */
export type ReferenceAssets = StaticAssets;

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

/** A plain-text answer: the shape every refusal in here takes. */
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

/**
 * Body plus headers for a hit. An html body is handed to `transformHtml`
 * first, so `content-length` is measured on what actually goes out.
 */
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
			// Vite fingerprints everything under assets/, so those are
			// immutable; the entry html must never be cached or a rebuilt
			// bundle keeps pointing at deleted chunks.
			"cache-control": html
				? "no-store"
				: file.includes(`${sep}assets${sep}`)
					? "public, max-age=31536000, immutable"
					: "no-cache",
		},
		body: sent,
	};
};

/**
 * Host a built SPA bundle under `base`. One implementation serves both
 * studio bundles; the differences between them are the three inputs below.
 */
export const createStaticAssets = (input: {
	/** Bundle root. Resolved once, and every request stays inside it. */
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
			// Without the trailing slash the browser resolves the document's
			// own relative urls one level up, and every asset 404s. The root
			// mount cannot hit this: its paths already start with the slash.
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

		// Checked per request, not once at startup: the bundle may well be
		// built while this connector is already running.
		if (!existsSync(indexFile)) return input.missing({ root, target });

		const body = await readAsset(file);
		if (body !== null) return hit(file, body, input.transformHtml);

		// A request that names a file type asked for that file; answering the
		// SPA's html would only be a mime error further down. Extensionless
		// paths are client routes, and those belong to the SPA.
		if (extname(target) !== "")
			return textAsset(404, `no such asset: ${target}`);

		const index = await readAsset(indexFile);
		if (index === null) return input.missing({ root, target });
		return hit(indexFile, index, input.transformHtml);
	};

	return { root, serve };
};

export const createReferenceAssets = (input?: {
	/** Bundle root; defaults to {@link defaultReferenceRoot}. */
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
