import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CliError } from "../../core/errors";

export const SENLY_START = "<!-- senly:start -->";
export const SENLY_END = "<!-- senly:end -->";

/** The rules every agent gets, without the markers. */
export const senlyBlock = (): string =>
	`## Senly billing

This project bills through Senly. The instance is exported as \`billing\` from the billing file (default \`src/billing.ts\`).

- Call the flat SDK from server code: \`billing.<resource>.<action>(params)\`, for example \`billing.checkout.sessions.create(...)\` or \`billing.subscriptions.list({ customer_id })\`.
- Never read from or write to Senly tables directly with SQL or an ORM. Go through the SDK.
- Amounts are integers in the currency's minor unit (cents).
- After changing the billing file, run \`npx @senly/cli migrate\`.
- Verify the setup with \`npx @senly/cli doctor\`.
- Docs: https://senly.app/docs`;

const SKILL_PATH = join("skills", "senly", "SKILL.md");

// Runs from src/commands/agents in development and from dist/ once built, so walk up to the package root.
const findSkill = (): string => {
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
				fix: "npx @senly/cli@latest agents",
			});
		}
		dir = parent;
	}
};

/** The Senly skill shipped in this package, installed for agents that support skills. */
export const senlySkill = (): Promise<string> => readFile(findSkill(), "utf8");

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
		const kept = existing.trimEnd();
		return kept === "" ? `${region}\n` : `${kept}\n\n${region}\n`;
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
