import { createHash } from "node:crypto";
import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { captureCli } from "../src/components/cli/media/capture";

const OUT_FILE = join(
	process.cwd(),
	"src/components/cli/media/generated-captures.json",
);

const CACHE_VERSION = "v3";

function computeFingerprint(): string {
	const hash = createHash("sha256").update(CACHE_VERSION);
	const cliSource = join(process.cwd(), "../../packages/cli/src");
	const files = [
		join(process.cwd(), "src/components/cli/media/capture.ts"),
		join(process.cwd(), "src/components/landing/cli-transcripts.ts"),
		...readdirSync(cliSource, { recursive: true, encoding: "utf8" })
			.filter((path) => path.endsWith(".ts"))
			.sort()
			.map((path) => join(cliSource, path)),
		join(process.cwd(), "../../packages/cli/dist/cli.js"),
	];
	for (const file of files) {
		try {
			const st = statSync(file);
			hash.update(`${file}:${st.size}:${Math.trunc(st.mtimeMs)}\n`);
		} catch {
			hash.update(`${file}:missing\n`);
		}
	}
	return hash.digest("hex").slice(0, 16);
}

const fingerprint = computeFingerprint();
if (existsSync(OUT_FILE)) {
	try {
		// SAFETY: generated-captures.json is written exclusively by this generator script.
		const existing = JSON.parse(readFileSync(OUT_FILE, "utf8")) as {
			fingerprint?: string;
		};
		if (existing.fingerprint === fingerprint) {
			process.exit(0);
		}
	} catch {}
}

const captures = await captureCli();
const output = JSON.stringify({ fingerprint, captures })
	.replaceAll(
		/(npx|bunx|pnpm dlx|yarn dlx) @senly\/([\w-]+)/g,
		"$1 @senlys/$2@next",
	)
	.replaceAll('\\"npx\\",\\"@senly/cli\\"', '\\"npx\\",\\"@senlys/cli@next\\"')
	.replaceAll(/(?:npm install|(?:bun|yarn|pnpm) add) [\w @/.-]+/g, (command) =>
		command.replaceAll(/@senly\/([\w-]+)/g, "@senlys/$1@next"),
	)
	.replaceAll("@senly/", "@senlys/");
writeFileSync(OUT_FILE, output, "utf8");
console.log("Generated CLI captures.");
process.exit(0);
