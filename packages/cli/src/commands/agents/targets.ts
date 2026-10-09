import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

import { CANDIDATES } from "../../core/config";
import { CliError, EXIT } from "../../core/errors";
import { exists, type PackageManager } from "../../core/project";
import { senlyBlock, senlySkill, upsertBlock } from "./block";

export const AGENT_IDS = [
	"claude",
	"codex",
	"cursor",
	"gemini",
	"copilot",
	"windsurf",
] as const;

export type AgentId = (typeof AGENT_IDS)[number];

export const AGENT_LABELS: Record<AgentId, string> = {
	claude: "Claude Code",
	codex: "Codex",
	cursor: "Cursor",
	gemini: "Gemini CLI",
	copilot: "GitHub Copilot",
	windsurf: "Windsurf",
};

export const isAgentId = (value: unknown): value is AgentId =>
	AGENT_IDS.some((id) => id === value);

/** A file the command would write: `before` is null when it doesn't exist yet. */
export interface FileChange {
	path: string;
	before: string | null;
	after: string;
}

const DESCRIPTION = "How to use Senly billing in this project";

type Target =
	| { path: string; kind: "block"; frontmatter?: string[] }
	| { path: string; kind: "skill" };

const TARGETS: Record<AgentId, Target[]> = {
	claude: [
		{ path: "CLAUDE.md", kind: "block" },
		{ path: ".claude/skills/senly/SKILL.md", kind: "skill" },
	],
	codex: [{ path: "AGENTS.md", kind: "block" }],
	cursor: [
		{
			path: ".cursor/rules/senly.mdc",
			kind: "block",
			frontmatter: [`description: ${DESCRIPTION}`, "alwaysApply: false"],
		},
	],
	gemini: [{ path: "GEMINI.md", kind: "block" }],
	copilot: [{ path: ".github/copilot-instructions.md", kind: "block" }],
	windsurf: [
		{
			path: ".windsurf/rules/senly.md",
			kind: "block",
			frontmatter: ["trigger: model_decision", `description: ${DESCRIPTION}`],
		},
	],
};

const readIfExists = async (path: string): Promise<string | null> => {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return null;
		}
		throw error;
	}
};

export const SELECTION_FILE = "senly.json";

const readSelection = async (
	cwd: string,
): Promise<{ text: string | null; data: Record<string, unknown> }> => {
	const path = join(cwd, SELECTION_FILE);
	const text = await readIfExists(path);
	if (text === null) return { text, data: {} };
	let data: unknown;
	let why = `It should look like { "agents": ["claude"] }.`;
	try {
		data = JSON.parse(text);
	} catch (error) {
		if (error instanceof Error) why = error.message;
	}
	if (typeof data !== "object" || data === null || Array.isArray(data)) {
		throw new CliError({
			code: "INVALID_SENLY_JSON",
			message: `${SELECTION_FILE} isn't a JSON object`,
			why,
			fix: `Fix or delete ${path}`,
		});
	}
	// SAFETY: checked above that it's a non-array object.
	return { text, data: data as Record<string, unknown> };
};

/** The agents saved in `senly.json`, in order. Unknown ids are dropped; no file means none. */
export const readSavedAgents = async (cwd: string): Promise<AgentId[]> => {
	const { agents } = (await readSelection(cwd)).data;
	return Array.isArray(agents) ? agents.filter(isAgentId) : [];
};

// Files or folders that show a project already uses an agent.
const SIGNS: Record<AgentId, string[]> = {
	claude: ["CLAUDE.md", ".claude"],
	codex: ["AGENTS.md", ".codex"],
	cursor: [".cursor", ".cursorrules"],
	gemini: ["GEMINI.md", ".gemini"],
	copilot: [".github/copilot-instructions.md"],
	windsurf: [".windsurf", ".windsurfrules"],
};

/** The agents this project already has files for, used as the default selection. */
export const detectAgents = (cwd: string): AgentId[] =>
	AGENT_IDS.filter((agent) =>
		SIGNS[agent].some((path) => existsSync(join(cwd, path))),
	);

/**
 * Reads a comma-separated agent list, deduped in first-seen order.
 * Unknown ids, or an empty list unless `allowEmpty`, throw UNKNOWN_AGENT with `fix` as the fix line.
 */
export const parseAgentList = (
	value: string,
	opts: { allowEmpty: boolean; fix: string },
): AgentId[] => {
	const ids = [
		...new Set(
			value
				.split(",")
				.map((id) => id.trim())
				.filter((id) => id !== ""),
		),
	];
	const unknown = ids.filter((id) => !isAgentId(id));
	if (unknown.length > 0 || (ids.length === 0 && !opts.allowEmpty)) {
		throw new CliError({
			code: "UNKNOWN_AGENT",
			message:
				unknown.length > 0
					? `Unknown agent: ${unknown.join(", ")}`
					: "No agent given",
			why: `Agents are a comma-separated list of: ${AGENT_IDS.join(", ")}.`,
			fix: opts.fix,
			exit: EXIT.usage,
		});
	}
	return ids.filter(isAgentId);
};

/** The saved `senly.json` agents when there are any, otherwise the detected ones. */
export const defaultAgentSelection = async (
	cwd: string,
): Promise<AgentId[]> => {
	const saved = await readSavedAgents(cwd);
	return saved.length > 0 ? saved : detectAgents(cwd);
};

/**
 * The billing file as a project-relative POSIX path: `config` when that file exists, otherwise the first discovery
 * candidate that does. Only checks paths; never loads the file.
 */
export const findBillingPath = async (
	cwd: string,
	config?: string,
): Promise<string | undefined> => {
	for (const candidate of config === undefined ? CANDIDATES : [config]) {
		const path = resolve(cwd, candidate);
		if (await exists(path, "file")) {
			return relative(cwd, path).split(sep).join("/");
		}
	}
	return undefined;
};

/** Every file `agents` writes for this selection, `senly.json` last. `billingPath` is project-relative. */
export const planAgentFiles = async (
	cwd: string,
	agents: readonly AgentId[],
	pm: PackageManager,
	billingPath?: string,
): Promise<FileChange[]> => {
	const changes: FileChange[] = [];
	const body = senlyBlock(pm, billingPath);
	for (const target of agents.flatMap((agent) => TARGETS[agent])) {
		const before = await readIfExists(join(cwd, target.path));
		if (target.kind === "skill") {
			changes.push({
				path: target.path,
				before,
				after: await senlySkill(pm, billingPath),
			});
			continue;
		}
		const frontmatter =
			before === null && target.frontmatter
				? `---\n${target.frontmatter.join("\n")}\n---\n\n`
				: "";
		changes.push({
			path: target.path,
			before,
			after: upsertBlock(before ?? frontmatter, body, target.path),
		});
	}

	const selection = await readSelection(cwd);
	changes.push({
		path: SELECTION_FILE,
		before: selection.text,
		after: `${JSON.stringify({ ...selection.data, agents }, null, 2)}\n`,
	});
	return changes;
};
