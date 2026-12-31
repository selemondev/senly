import { execFile, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { z } from "zod";

import {
	ERROR_TYPE,
	readAgentGuidance,
} from "../../../packages/shared/src/error-types";
import { buildErrorReference } from "./error-reference";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ERROR_FIXTURES = [
	"packages/errors/tests/fixtures/mpesa-served-errors.json",
	"packages/provider/tests/daraja/fixtures/mpesa-served-errors.json",
];
const errorCatalog = z.record(
	z.string(),
	z.object({
		code: z.string().regex(/^[a-z0-9_]+$/),
		type: z.enum(ERROR_TYPE),
		statusCode: z.number(),
		message: z.string(),
		action: z.string(),
		customerMessage: z.string(),
		url: z.string(),
		agent: z.unknown().transform(readAgentGuidance).nonoptional(),
	}),
);

export function archivedMdx(source: string): string {
	return source
		.replace(/^## Try an x402 request\n[\s\S]*?<X402RouteDemo \/>\n\n/m, "")
		.replaceAll(/(<include meta=['"])(?:twoslash )?/g, "$1notwoslash ")
		.replaceAll(
			/^(```(?:tsx?|vue|svelte)\b)(?: twoslash)?(.*)\n([\s\S]*?)^```/gm,
			(_, fence: string, meta: string, code: string) => {
				const visible = code
					.replace(/^[\s\S]*?\/\/ ---cut---\n/, "")
					.replace(/^[ \t]*\/\/ ---cut-after---[\s\S]*$/m, "");
				return `${fence} notwoslash${meta}\n${visible}\`\`\``;
			},
		);
}

export async function readSnapshot(
	version: string,
	ref: string,
): Promise<Map<string, string>> {
	if (!/^[a-f0-9]{40}$/.test(ref)) {
		throw new Error(`The ${version} docs snapshot needs a full commit ID.`);
	}
	const { stdout } = await promisify(execFile)(
		"git",
		[
			"ls-tree",
			"-rz",
			"--format=%(objectname) %(path)",
			ref,
			"--",
			"apps/docs/content/docs",
			"apps/docs/snippets",
			...ERROR_FIXTURES,
		],
		{ cwd: ROOT, encoding: "utf8", maxBuffer: Infinity },
	);
	const blobs = execFileSync("git", ["cat-file", "--batch=%(rest)", "-Z"], {
		cwd: ROOT,
		input: stdout,
		encoding: "utf8",
		maxBuffer: Infinity,
	}).split("\0");
	const files = new Map<string, string>();
	let errors: unknown;
	for (let i = 0; i < blobs.length - 1; i += 2) {
		const path = blobs[i];
		const source = blobs[i + 1];
		if (
			!path ||
			(!path.startsWith("apps/docs/") && !ERROR_FIXTURES.includes(path))
		) {
			throw new Error(`Invalid docs snapshot for ${version} at ${ref}.`);
		}
		if (source === undefined) throw new Error(`Missing ${path} at ${ref}.`);
		if (ERROR_FIXTURES.includes(path)) {
			errors = JSON.parse(source);
			continue;
		}
		const key = path.replace(/^apps\/docs\/(?:content\/)?/, "");
		files.set(key, key.endsWith(".mdx") ? archivedMdx(source) : source);
	}
	if (!files.get("snippets/billing.ts")?.includes(`version: "${version}"`)) {
		throw new Error(`The billing example at ${ref} does not use ${version}.`);
	}
	const definitions = Object.values(errorCatalog.parse(errors));
	if (!definitions.length)
		throw new Error(`No error definitions for ${version}.`);
	for (const file of buildErrorReference(definitions))
		files.set(file.path, file.content);
	return files;
}
