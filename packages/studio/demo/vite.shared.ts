import { statSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import type { Alias, Plugin } from "vite";

const require = createRequire(import.meta.url);
const local = (path: string): string =>
	fileURLToPath(new URL(path, import.meta.url));

export const DIST = local("./dist");

/** Where the shared worker lives in the built site; the docs serve `dist/app` at `/studio/app/`. */
export const WORKER_BASE = "/studio/app/worker/";

const PGLITE_DIST = dirname(require.resolve("@electric-sql/pglite"));

// Core and the connector are node code: these swap the modules a browser cannot load for ones it can.
export const workerAliases: Alias[] = [
	{ find: "@senly/studio/runtime", replacement: local("../src/runtime.ts") },
	{ find: "@demo/pglite-assets", replacement: PGLITE_DIST },
	{ find: /^bullmq$/, replacement: local("./src/stubs/bullmq.ts") },
	{ find: /^ioredis$/, replacement: local("./src/stubs/ioredis.ts") },
	{ find: /^pg$/, replacement: local("./src/stubs/pg.ts") },
	{ find: /^mysql2(\/promise)?$/, replacement: local("./src/stubs/mysql2.ts") },
	{
		find: /^(node:)?async_hooks$/,
		replacement: local("./src/stubs/async-hooks.ts"),
	},
	{
		find: /^(node:)?crypto$/,
		replacement: local("./src/stubs/crypto-lite.ts"),
	},
	{
		find: /^(node:)?module$/,
		replacement: local("./src/stubs/node-module.ts"),
	},
	// opossum does `class extends require("events")`, which needs the CommonJS package, not an ESM polyfill.
	{
		find: /^(node:)?events$/,
		replacement: require.resolve("events/events.js"),
	},
	{ find: /^(node:)?buffer$/, replacement: require.resolve("buffer/index.js") },
];

const STUB_PREFIX = "\0demo-node:";
const BUILTINS = new Set(builtinModules);

/**
 * Every other node builtin becomes a module whose named exports throw when called. Core and PGlite import
 * these on server-only paths; the bundler needs the names to exist, and a demo path that reaches one fails loudly.
 */
export const nodeBuiltinStubs = (): Plugin => ({
	name: "studio-demo-node-builtins",
	enforce: "pre",
	resolveId(id) {
		const name = id.startsWith("node:") ? id.slice(5) : id;
		if (!id.startsWith("node:") && !BUILTINS.has(name)) return null;
		return `${STUB_PREFIX}${name}`;
	},
	load(id) {
		if (!id.startsWith(STUB_PREFIX)) return null;
		const name = JSON.stringify(id.slice(STUB_PREFIX.length));
		return {
			code: `const unavailable = (key) => function () { throw new Error("node:" + ${name} + " " + String(key) + " is unavailable in the browser demo"); };
const stub = new Proxy({}, { get: (target, key) => key === "__esModule" ? undefined : (target[key] ??= unavailable(key)) });
export default stub;`,
			syntheticNamedExports: "default",
		};
	},
});

export const workerDefines = () => ({
	// Without this the bundler folds `process.env` to `{}` and core boots outside studio mode.
	"process.env.SENLY_STUDIO": JSON.stringify("1"),
	__DEMO_ASSET_BYTES__: JSON.stringify({
		pgliteWasm: statSync(`${PGLITE_DIST}/pglite.wasm`).size,
		pgliteData: statSync(`${PGLITE_DIST}/pglite.data`).size,
		initdbWasm: statSync(`${PGLITE_DIST}/initdb.wasm`).size,
		fixture: statSync(`${DIST}/data/fixture.tar.gz`).size,
	}),
});

/** Set by `scripts/build.ts` once the worker is built, since its file name carries a content hash. */
export const workerUrlDefine = () => {
	const file = process.env.STUDIO_DEMO_WORKER_FILE;
	if (file === undefined) {
		throw new Error(
			"STUDIO_DEMO_WORKER_FILE is unset: build with `bun run build`, which builds the worker first.",
		);
	}
	return { __DEMO_WORKER_URL__: JSON.stringify(`${WORKER_BASE}${file}`) };
};
