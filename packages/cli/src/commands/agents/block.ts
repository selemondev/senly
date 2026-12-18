import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CliError } from "../../core/errors";
import { DOCS } from "../../core/links";
import { type PackageManager, runCommand } from "../../core/project";
import { applySkillCommands, renderSkillCommands } from "../../core/skill";
import { describeAll } from "../../framework/describe";

export const SENLY_START = "<!-- senly:start -->";
export const SENLY_END = "<!-- senly:end -->";

const CLI = "npx @senly/cli";
const withRunner = (text: string, pm: PackageManager): string =>
	text.replaceAll(CLI, runCommand(pm, "@senly/cli", []).join(" "));

const DEFAULT_BILLING = "src/billing.ts";

export const senlyBlock = (
	pm: PackageManager,
	billingPath = DEFAULT_BILLING,
): string =>
	withRunner(
		`## Senly billing

This project bills through Senly. The instance is exported as \`billing\` from \`${billingPath}\`.

- Call the flat SDK from server code: \`billing.<resource>.<action>(params)\`, for example \`billing.checkout.sessions.create(...)\` or \`billing.subscriptions.list({ customer_id })\`.
- Money-moving calls (payment intents, refunds, credit notes, balance transactions, invoice pay, checkout sessions, payment links, subscriptions, subscription items, subscription seats) need a stable key: \`billing.refunds.create(params, { idempotencyKey })\`. Without one they fail with \`IDEMPOTENCY_KEY_REQUIRED\`.
- Never read from or write to Senly tables directly with SQL or an ORM. Go through the SDK.
- Amounts are integers in the currency's minor unit (cents).
- After changing the billing file, run \`${CLI} migrate\`.
- Verify the setup with \`${CLI} doctor\`.
- When \`@senly/mcp\` is connected, use its tools (\`senly_env_check\`, \`senly_search_docs\`, \`senly_search_api\`, \`senly_lookup_error\`, \`senly_diagnose\`) instead of inspecting \`.env\` files or guessing routes.
- Docs: ${DOCS}`,
		pm,
	);

const SKILL_PATH = join("skills", "senly", "SKILL.md");

const findSkill = (pm: PackageManager): string => {
	let dir = dirname(fileURLToPath(import.meta.url));
	for (;;) {
		const candidate = join(dir, SKILL_PATH);
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) {
			throw new CliError({
				reason: "skill_missing",
				message:
					"Can't read the Senly skill file. It's missing from @senly/cli.",
				rows: [["Expected", SKILL_PATH]],
				fix: {
					text: "Reinstall the package, then run:",
					command: runCommand(pm, "@senly/cli@latest", ["agents"]).join(" "),
				},
			});
		}
		dir = parent;
	}
};

export const senlySkill = async (
	pm: PackageManager,
	billingPath = DEFAULT_BILLING,
): Promise<string> => {
	const template = await readFile(findSkill(pm), "utf8");
	const { main } = await import("../../main");
	const commands = renderSkillCommands(await describeAll(main));
	const skill = applySkillCommands(template, commands)
		.replaceAll("https://senly.dev/docs/lifecycles", `${DOCS}/concepts/events`)
		.replaceAll("https://senly.dev/docs", DOCS)
		.replaceAll(DEFAULT_BILLING, billingPath);
	return withRunner(skill, pm);
};

export const upsertBlock = (
	existing: string,
	body: string,
	path: string,
): string => {
	const eol = existing.includes("\r\n") ? "\r\n" : "\n";
	const region = `${SENLY_START}\n${body}\n${SENLY_END}`.replace(/\r?\n/g, eol);
	const start = existing.indexOf(SENLY_START);
	if (start === -1) {
		if (existing === "") return `${region}\n`;
		const gap = existing.endsWith(eol + eol)
			? ""
			: existing.endsWith(eol)
				? eol
				: eol + eol;
		return `${existing}${gap}${region}${eol}`;
	}
	const end = existing.indexOf(SENLY_END, start);
	if (end === -1) {
		throw new CliError({
			reason: "broken_markers",
			message: `Can't update ${path}. It has a Senly start marker without an end marker.`,
			why: `The Senly block is everything between ${SENLY_START} and ${SENLY_END}.`,
			fix: {
				text: `Add ${SENLY_END} after the Senly block in ${path}, or delete the ${SENLY_START} line.`,
			},
		});
	}
	return `${existing.slice(0, start)}${region}${existing.slice(end + SENLY_END.length)}`;
};

export const hasBlock = (text: string): boolean => text.includes(SENLY_START);

const FRONTMATTER_ONLY = /^---\n[\s\S]*?\n---\s*$/;

export const removeBlock = (existing: string): string | null => {
	const start = existing.indexOf(SENLY_START);
	if (start === -1) return null;
	const end = existing.indexOf(SENLY_END, start);
	if (end === -1) return null;
	const before = existing.slice(0, start).trimEnd();
	const after = existing.slice(end + SENLY_END.length).trimStart();
	const rest = [before, after].filter((part) => part !== "").join("\n\n");
	if (rest === "" || FRONTMATTER_ONLY.test(rest)) return "";
	return `${rest}\n`;
};
