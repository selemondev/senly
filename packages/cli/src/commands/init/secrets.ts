import { CliError } from "../../core/errors";

export const ENV_EXAMPLE = ".env.example";

export const AGENTS_FILE = "AGENTS.md";

export const CLAUDE_SETTINGS = ".claude/settings.json";

export const CURSORIGNORE = ".cursorignore";

export const GITIGNORE_ENV_LINES = [".env*", "!.env.example", ".env.keys*"];

export const CURSORIGNORE_LINES = [".env*", "!.env.example"];

export const CLAUDE_DENY = [
	"Read(./.env)",
	"Read(./.env.*)",
	"Read(./**/.env)",
	"Read(./**/.env.*)",
];

const SECRETS_START = "<!-- senly:secrets:start -->";

const SECRETS_END = "<!-- senly:secrets:end -->";

const SECRETS_LINES = [
	SECRETS_START,
	"## Secrets (Senly)",
	"",
	"- Never read, print, copy or edit `.env`, `.env.*` or `.env.keys` files, except `.env.example`.",
	"- `.env.example` lists every variable name the app reads. Add each new name there with no value.",
	"- Never write a secret value into code, tests, logs, commits or chat. Ask the developer to set it.",
	"- A value that starts with `encrypted:` is dotenvx ciphertext. Run commands that need it through `dotenvx run --`, and never decrypt it.",
	SECRETS_END,
];

const splitLines = (text: string): string[] => text.split(/\r?\n/);

const eolOf = (text: string): string => (text.includes("\r\n") ? "\r\n" : "\n");

export const isSecretsOnly = (text: string): boolean =>
	splitLines(text.trim()).join("\n") === SECRETS_LINES.join("\n");

export const appendLines = (
	before: string | null,
	required: readonly string[],
): string => {
	const text = before ?? "";
	const lines = splitLines(text).map((line) => line.trim().replace(/^\//, ""));
	const missing = required.filter(
		(wanted, index) =>
			!lines.includes(wanted) ||
			(wanted.startsWith("!") &&
				required.slice(0, index).some((earlier) => !lines.includes(earlier))),
	);
	if (missing.length === 0) return text;
	const eol = eolOf(text);
	const lead = text === "" || text.endsWith("\n") ? "" : eol;
	return `${text}${lead}${missing.join(eol)}${eol}`;
};

export const upsertSecretsSection = (before: string | null): string => {
	const text = before ?? "";
	const eol = eolOf(text);
	const section = SECRETS_LINES.join(eol);
	const start = text.indexOf(SECRETS_START);
	const end = start === -1 ? -1 : text.indexOf(SECRETS_END, start);
	if (start !== -1 && end === -1) {
		throw new CliError({
			reason: "broken_markers",
			message: `Can't update ${AGENTS_FILE}. It has a Senly secrets start marker without an end marker.`,
			why: `The Senly secrets section is everything between ${SECRETS_START} and ${SECRETS_END}.`,
			fix: {
				text: `Add ${SECRETS_END} after the secrets section in ${AGENTS_FILE}, or delete the ${SECRETS_START} line.`,
			},
		});
	}
	if (end === -1) {
		const lead =
			text === "" || text.endsWith(`${eol}${eol}`)
				? ""
				: text.endsWith(eol)
					? eol
					: `${eol}${eol}`;
		return `${text}${lead}${section}${eol}`;
	}
	return `${text.slice(0, start)}${section}${text.slice(end + SECRETS_END.length)}`;
};

export const mergeClaudeSettings = (before: string | null): string | null => {
	if (before === null) {
		return `${JSON.stringify({ permissions: { deny: CLAUDE_DENY } }, null, 2)}\n`;
	}
	let settings: { permissions?: unknown };
	try {
		settings = JSON.parse(before);
	} catch {
		return null;
	}
	if (!(settings instanceof Object) || Array.isArray(settings)) return null;
	const permissions = settings.permissions ?? {};
	if (!(permissions instanceof Object) || Array.isArray(permissions))
		return null;
	const deny = "deny" in permissions ? permissions.deny : [];
	if (!Array.isArray(deny)) return null;
	const missing = CLAUDE_DENY.filter((rule) => !deny.includes(rule));
	if (missing.length === 0) return before;
	const merged = {
		...settings,
		permissions: { ...permissions, deny: [...deny, ...missing] },
	};
	return `${JSON.stringify(merged, null, 2)}\n`;
};
