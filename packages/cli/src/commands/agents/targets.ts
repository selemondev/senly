import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

import { CANDIDATES } from "../../core/config";
import { CliError } from "../../core/errors";
import { exists, type PackageManager } from "../../core/project";
import { plain } from "../../core/redact";
import { AGENTS_FILE, isSecretsOnly } from "../init/secrets";
import {
	hasBlock,
	removeBlock,
	senlyBlock,
	senlySkill,
	upsertBlock,
} from "./block";

export const AGENT_IDS = [
	"claude",
	"codex",
	"cursor",
	"gemini",
	"copilot",
	"zed",
] as const;

export type AgentId = (typeof AGENT_IDS)[number];

export const AGENT_LABELS: Record<AgentId, string> = {
	claude: "Claude Code",
	codex: "Codex",
	cursor: "Grok Build (Cursor)",
	gemini: "Gemini CLI",
	copilot: "GitHub Copilot",
	zed: "Zed",
};

export const isAgentId = (value: unknown): value is AgentId =>
	AGENT_IDS.some((id) => id === value);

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
	zed: [{ path: ".rules", kind: "block" }],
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

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

type JsonObject = Readonly<Record<string, JsonValue>>;

const readSelection = async (
	cwd: string,
): Promise<{ text: string | null; data: JsonObject }> => {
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
	if (!(data instanceof Object) || Array.isArray(data)) {
		throw new CliError({
			reason: "invalid_config",
			message: `Can't read ${SELECTION_FILE}. It isn't a JSON object.`,
			rows: [
				["File", path],
				["Cause", plain(why)],
			],
			fix: { text: `Fix or delete ${path}, then run the command again.` },
		});
	}
	// SAFETY: JSON.parse only produces JsonValue trees, and we checked above that it's a non-array object.
	return { text, data: data as JsonObject };
};

export const readSavedAgents = async (cwd: string): Promise<AgentId[]> => {
	const { agents } = (await readSelection(cwd)).data;
	return Array.isArray(agents) ? agents.filter(isAgentId) : [];
};

const SIGNS: Record<AgentId, string[]> = {
	claude: ["CLAUDE.md", ".claude"],
	codex: ["AGENTS.md", ".codex"],
	cursor: [".cursor", ".cursorrules"],
	gemini: ["GEMINI.md", ".gemini"],
	copilot: [".github/copilot-instructions.md"],
	zed: [".zed", ".rules"],
};

const signals = (cwd: string, path: string): boolean => {
	const full = join(cwd, path);
	if (!existsSync(full)) return false;
	return path !== AGENTS_FILE || !isSecretsOnly(readFileSync(full, "utf8"));
};

export const detectAgents = (cwd: string): AgentId[] =>
	AGENT_IDS.filter((agent) => SIGNS[agent].some((path) => signals(cwd, path)));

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
			reason: "unknown_agent",
			message:
				unknown.length > 0
					? `Can't select agent ${unknown.map(plain).join(", ")}. ${unknown.length === 1 ? "It isn't a known agent" : "They aren't known agents"}.`
					: "Can't select an agent. None was given.",
			rows: [["Agents", AGENT_IDS.join(", ")]],
			fix: { text: "Run:", command: opts.fix },
			data: { agents: unknown },
		});
	}
	return ids.filter(isAgentId);
};

export const defaultAgentSelection = async (
	cwd: string,
): Promise<AgentId[]> => {
	const saved = await readSavedAgents(cwd);
	return saved.length > 0 ? saved : detectAgents(cwd);
};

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

export interface AgentState {
	id: AgentId;
	installed: boolean;
	files: string[];
}

export const agentStates = async (cwd: string): Promise<AgentState[]> => {
	const states: AgentState[] = [];
	for (const id of AGENT_IDS) {
		const files: string[] = [];
		for (const target of TARGETS[id]) {
			const text = await readIfExists(join(cwd, target.path));
			if (text === null) continue;
			if (target.kind === "skill" || hasBlock(text)) files.push(target.path);
		}
		states.push({ id, installed: files.length > 0, files });
	}
	return states;
};

export interface RemoveChange {
	path: string;
	before: string;
	after: string | null;
}

export const planAgentRemoval = async (
	cwd: string,
	agents: readonly AgentId[],
): Promise<RemoveChange[]> => {
	const changes: RemoveChange[] = [];
	for (const target of agents.flatMap((agent) => TARGETS[agent])) {
		const before = await readIfExists(join(cwd, target.path));
		if (before === null) continue;
		if (target.kind === "skill") {
			changes.push({ path: target.path, before, after: null });
			continue;
		}
		const after = removeBlock(before);
		if (after !== null) {
			changes.push({
				path: target.path,
				before,
				after: after === "" ? null : after,
			});
		}
	}
	const selection = await readSelection(cwd);
	const saved = await readSavedAgents(cwd);
	const kept = saved.filter((agent) => !agents.includes(agent));
	if (selection.text !== null && kept.length !== saved.length) {
		changes.push({
			path: SELECTION_FILE,
			before: selection.text,
			after: `${JSON.stringify({ ...selection.data, agents: kept }, null, 2)}\n`,
		});
	}
	return changes;
};
