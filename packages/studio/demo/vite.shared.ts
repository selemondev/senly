import { readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Alias, Plugin } from "vite";

const require = createRequire(import.meta.url);
const local = (path: string): string =>
	fileURLToPath(new URL(path, import.meta.url));

export const DIST = local("./dist");

export const WORKER_BASE = "/studio/app/worker/";

const PGLITE_DIST = dirname(require.resolve("@electric-sql/pglite"));

const PG_TYPE_PARSERS = createRequire(require.resolve("pg")).resolve(
	"pg-types",
);

export const workerAliases: Alias[] = [
	{ find: "@senly/studio/runtime", replacement: local("../src/runtime.ts") },
	{ find: "@demo/pglite-assets", replacement: PGLITE_DIST },
	{ find: /^@demo\/pg-types$/, replacement: PG_TYPE_PARSERS },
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
	{
		find: /^(node:)?events$/,
		replacement: require.resolve("events/events.js"),
	},
	{ find: /^(node:)?buffer$/, replacement: local("./src/stubs/buffer.ts") },
];

const CORE_SRC = local("../../senly/src");
const PEER_CALL = /importPeer(?:<[^>]*>)?\(\s*"([^"]+)"/g;
const PEER_LOADER = "var importPeer = (specifier) => import(specifier);";

const corePeers = (): string[] => {
	const peers = new Set<string>();
	for (const file of readdirSync(CORE_SRC, {
		recursive: true,
		encoding: "utf8",
	})) {
		if (!file.endsWith(".ts")) continue;
		const source = readFileSync(join(CORE_SRC, file), "utf8");
		for (const [, peer] of source.matchAll(PEER_CALL)) {
			if (peer) peers.add(peer);
		}
	}
	return [...peers].sort();
};

export const corePeerImports = (): Plugin => {
	let rewritten = false;
	return {
		name: "studio-demo-core-peers",
		transform(code) {
			if (!code.includes(PEER_LOADER)) return null;
			rewritten = true;
			const cases = corePeers()
				.map((peer) => {
					const name = JSON.stringify(peer);
					return `case ${name}: return import(${name});`;
				})
				.join(" ");
			return code.replace(
				PEER_LOADER,
				`var importPeer = (specifier) => { switch (specifier) { ${cases} default: return Promise.reject(new Error("Unknown peer " + specifier)); } };`,
			);
		},
		buildEnd(error) {
			if (!error && !rewritten) {
				this.error(
					"Core's importPeer loader was not found; update corePeerImports",
				);
			}
		},
	};
};

const STUB_PREFIX = "\0demo-node:";
const BUILTINS = new Set(builtinModules);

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
		const moduleName = id.slice(STUB_PREFIX.length);
		const name = JSON.stringify(moduleName);
		const exportNames = BUILTINS.has(moduleName)
			? Object.keys(require(`node:${moduleName}`)).filter(
					(key) => key !== "default" && /^[A-Za-z_$][\w$]*$/.test(key),
				)
			: [];
		return `const unavailable = (key) => function () { if (new.target) return; throw new Error("node:" + ${name} + " " + String(key) + " is unavailable in the browser demo"); };
const stub = new Proxy({}, { get: (target, key) => key === "__esModule" ? undefined : (target[key] ??= unavailable(key)) });
export default stub;
${exportNames.map((key) => `export const ${key} = stub.${key};`).join("\n")}`;
	},
});

export const workerDefines = () => ({
	"process.env.SENLY_STUDIO": JSON.stringify("1"),
	"process.env.NODE_ENV": JSON.stringify("development"),
	__DEMO_ASSET_BYTES__: JSON.stringify({
		pgliteWasm: statSync(`${PGLITE_DIST}/pglite.wasm`).size,
		pgliteData: statSync(`${PGLITE_DIST}/pglite.data`).size,
		initdbWasm: statSync(`${PGLITE_DIST}/initdb.wasm`).size,
		fixture: statSync(`${DIST}/data/fixture.tar.gz`).size,
	}),
});

export const workerUrlDefine = () => {
	const file = process.env.STUDIO_DEMO_WORKER_FILE;
	if (file === undefined) {
		throw new Error(
			"STUDIO_DEMO_WORKER_FILE is unset: build with `bun run build`, which builds the worker first.",
		);
	}
	return { __DEMO_WORKER_URL__: JSON.stringify(`${WORKER_BASE}${file}`) };
};
