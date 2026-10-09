import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CliError } from "../../core/errors";
import { type PackageManager, runCommand } from "../../core/project";

export const SENLY_START = "<!-- senly:start -->";
export const SENLY_END = "<!-- senly:end -->";

// The shipped texts spell the CLI as npx; each project gets its own package manager's runner.
const CLI = "npx @senly/cli";
const withRunner = (text: string, pm: PackageManager): string =>
	text.replaceAll(CLI, runCommand(pm, "@senly/cli", []).join(" "));

// The shipped skill names this path; each project gets its own billing file.
const DEFAULT_BILLING = "src/billing.ts";

/** The rules every agent gets, without the markers. `billingPath` is project-relative. */
export const senlyBlock = (
	pm: PackageManager,
	billingPath = DEFAULT_BILLING,
): string =>
	withRunner(
		`## Senly billing

This project bills through Senly. The instance is exported as \`billing\` from \`${billingPath}\`.

- Call the flat SDK from server code: \`billing.<resource>.<action>(params)\`, for example \`billing.checkout.sessions.create(...)\` or \`billing.subscriptions.list({ customer_id })\`.
- Never read from or write to Senly tables directly with SQL or an ORM. Go through the SDK.
- Amounts are integers in the currency's minor unit (cents).
- After changing the billing file, run \`${CLI} migrate\`.
- Verify the setup with \`${CLI} doctor\`.
- Docs: https://senly.app/docs`,
		pm,
	);

const SKILL_PATH = join("skills", "senly", "SKILL.md");

// Runs from src/commands/agents in development and from dist/ once built, so walk up to the package root.
const findSkill = (pm: PackageManager): string => {
	let dir = dirname(fileURLToPath(import.meta.url));
	for (;;) {
		const candidate = join(dir, SKILL_PATH);
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) {
			throw new CliError({
				code: "SKILL_MISSING",
				message: "The Senly skill file is missing from @senly/cli",
				why: `${SKILL_PATH} wasn't found next to the installed package.`,
				fix: runCommand(pm, "@senly/cli@latest", ["agents"]).join(" "),
			});
		}
		dir = parent;
	}
};

/** The Senly skill shipped in this package, with CLI commands in the project's runner and its billing file path. */
export const senlySkill = async (
	pm: PackageManager,
	billingPath = DEFAULT_BILLING,
): Promise<string> =>
	withRunner(
		(await readFile(findSkill(pm), "utf8")).replaceAll(
			DEFAULT_BILLING,
			billingPath,
		),
		pm,
	);

/**
 * Puts `body` between the Senly markers in `existing`: replaces the marked region when there is one, otherwise appends
 * it. Everything outside the markers is kept byte for byte.
 */
export const upsertBlock = (
	existing: string,
	body: string,
	path: string,
): string => {
	const region = `${SENLY_START}\n${body}\n${SENLY_END}`;
	const start = existing.indexOf(SENLY_START);
	if (start === -1) {
		if (existing === "") return `${region}\n`;
		const eol = existing.includes("\r\n") ? "\r\n" : "\n";
		const gap = existing.endsWith(eol + eol)
			? ""
			: existing.endsWith(eol)
				? eol
				: eol + eol;
		return `${existing}${gap}${region}\n`;
	}
	const end = existing.indexOf(SENLY_END, start);
	if (end === -1) {
		throw new CliError({
			code: "BROKEN_MARKERS",
			message: `${path} has a Senly start marker without an end marker`,
			why: `The Senly block is everything between ${SENLY_START} and ${SENLY_END}.`,
			fix: `Add ${SENLY_END} after the Senly block in ${path}, or delete the ${SENLY_START} line`,
		});
	}
	return `${existing.slice(0, start)}${region}${existing.slice(end + SENLY_END.length)}`;
};
