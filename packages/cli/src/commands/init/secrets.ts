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

const SECRETS_HEADING = "## Secrets (Senly)";

const SECRETS_SECTION = `${SECRETS_HEADING}

- Never read, print, copy or edit \`.env\`, \`.env.*\` or \`.env.keys\` files, except \`.env.example\`.
- \`.env.example\` lists every variable name the app reads. Add each new name there with no value.
- Never write a secret value into code, tests, logs, commits or chat. Ask the developer to set it.
- A value that starts with \`encrypted:\` is dotenvx ciphertext. Run commands that need it through \`dotenvx run --\`, and never decrypt it.
`;

export const isSecretsOnly = (text: string): boolean =>
	text.trim() === SECRETS_SECTION.trim();

export const appendLines = (
	before: string | null,
	required: readonly string[],
): string => {
	const text = before ?? "";
	const lines = text.split("\n").map((line) => line.trim().replace(/^\//, ""));
	const missing = required.filter((wanted) => !lines.includes(wanted));
	if (missing.length === 0) return text;
	const lead = text === "" || text.endsWith("\n") ? "" : "\n";
	return `${text}${lead}${missing.join("\n")}\n`;
};

export const upsertSecretsSection = (before: string | null): string => {
	const text = before ?? "";
	const lines = text.split("\n");
	const start = lines.indexOf(SECRETS_HEADING);
	if (start === -1) {
		const lead =
			text === "" || text.endsWith("\n\n")
				? ""
				: text.endsWith("\n")
					? "\n"
					: "\n\n";
		return `${text}${lead}${SECRETS_SECTION}`;
	}
	const next = lines.findIndex(
		(line, index) => index > start && /^#{1,2} /.test(line),
	);
	const head = start === 0 ? "" : `${lines.slice(0, start).join("\n")}\n`;
	const tail = next === -1 ? "" : `\n${lines.slice(next).join("\n")}`;
	return `${head}${SECRETS_SECTION}${tail}`;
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
