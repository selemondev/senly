import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const entry = resolve(root, "src/plugins/tunnel/worker/relay.ts");
const output = resolve(root, "src/plugins/tunnel/relay-worker.generated.ts");

const bundleRelayWorker = async (): Promise<string> => {
	const result = await Bun.build({
		entrypoints: [entry],
		target: "browser",
		format: "esm",
		minify: false,
		sourcemap: "none",
		external: ["node:*"],
	});
	if (!result.success) {
		throw new AggregateError(result.logs, "The relay Worker did not bundle.");
	}
	const [artifact] = result.outputs;
	if (!artifact) throw new Error("The relay Worker bundle has no output.");
	return artifact.text();
};

const next = `export const RELAY_WORKER_SOURCE = ${JSON.stringify(await bundleRelayWorker())};\n`;

if (process.argv.includes("--check")) {
	if ((await readFile(output, "utf8")) !== next) {
		console.error(
			"relay-worker.generated.ts is out of date. Run `bun run build:relay-worker` in packages/senly.",
		);
		process.exit(1);
	}
} else {
	await writeFile(output, next);
}
