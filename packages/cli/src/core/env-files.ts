import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describeProviders } from "@senly/core";

import { detectAgents, readSavedAgents } from "../commands/agents/targets";
import {
	CLAUDE_DENY,
	CLAUDE_SETTINGS,
	CURSORIGNORE,
	CURSORIGNORE_LINES,
	ENV_EXAMPLE,
	appendLines,
	mergeClaudeSettings,
} from "../commands/init/secrets";
import { run } from "./exec";
import {
	ENV_FILES,
	type EnvLine,
	hasProjectDotenvx,
	isEncrypted,
	parseEnvLines,
	type ProjectEnv,
	runCommand,
} from "./project";
import { invokingRunner } from "./runner";

export type EnvFileCode =
	| "plaintext_secret_tracked"
	| "plaintext_tracked"
	| "env_keys_exposed"
	| "env_keys_in_workspace"
	| "private_key_in_env_file"
	| "no_key_source"
	| "decryption_failed"
	| "public_key_missing"
	| "ciphertext_in_process_env"
	| "unexpanded_reference"
	| "dockerignore_missing_keys"
	| "encrypted_env_tracked"
	| "agent_deny_rules_missing";

export interface NextCommand {
	command: string;
	argv: string[];
}

export interface Finding {
	code: string;
	status: "fail" | "warn";
	file: string | null;
	line: number | null;
	variables: string[];
	message: string;
	next: NextCommand[];
	docs: string | null;
	userActionRequired: boolean;
}

const DOCS = "https://senly.dev/docs";

export const ENV_DOCS = {
	runbook: `${DOCS}/runbooks/leaked-env-key`,
	environments: `${DOCS}/environments`,
	secrets: `${DOCS}/secrets`,
	encrypted: `${DOCS}/encrypted-env`,
	deploy: `${DOCS}/deploy-secrets`,
	agents: `${DOCS}/coding-agents`,
} as const;

const PUBLIC_PREFIXES = [
	"DOTENV_PUBLIC_KEY",
	"NEXT_PUBLIC_",
	"VITE_",
	"PUBLIC_",
];

const PRIVATE_KEY = "DOTENV_PRIVATE_KEY";

const KEYS_FILE = /^\.env\.keys/;

const nextCommand = (argv: string[]): NextCommand => ({
	command: argv.join(" "),
	argv,
});

const runner = () => invokingRunner() ?? "npm";

export const dotenvxRun = (file: string, words: string[]): NextCommand =>
	nextCommand([
		...runCommand(runner(), "@dotenvx/dotenvx", ["run", "-f", file, "--"]),
		...runCommand(runner(), "@senly/cli", words),
	]);

const finding = (
	code: EnvFileCode,
	fields: Partial<Omit<Finding, "code">> & Pick<Finding, "status" | "message">,
): Finding => ({
	code,
	file: null,
	line: null,
	variables: [],
	next: [],
	docs: null,
	userActionRequired: code !== "agent_deny_rules_missing",
	...fields,
});

const readText = async (path: string): Promise<string | null> => {
	try {
		return await readFile(path, "utf8");
	} catch {
		return null;
	}
};

interface GitView {
	tracked: ReadonlySet<string>;
	ignored: ReadonlySet<string>;
}

const lines = (text: string): string[] =>
	text.split(/\r?\n/).filter((line) => line !== "");

const readGit = async (
	cwd: string,
	files: string[],
): Promise<GitView | null> => {
	try {
		const inside = await run("git", ["rev-parse", "--is-inside-work-tree"], {
			cwd,
			shell: false,
		});
		if (inside.code !== 0 || inside.stdout.trim() !== "true") return null;
		if (files.length === 0) return { tracked: new Set(), ignored: new Set() };
		const [tracked, ignored] = await Promise.all([
			run("git", ["ls-files", "--", ...files], { cwd, shell: false }),
			run("git", ["check-ignore", "--", ...files], { cwd, shell: false }),
		]);
		return {
			tracked: new Set(lines(tracked.stdout)),
			ignored: new Set(lines(ignored.stdout)),
		};
	} catch {
		return null;
	}
};

const globToRegExp = (pattern: string): RegExp => {
	let source = "";
	for (let index = 0; index < pattern.length; index += 1) {
		const char = pattern[index] ?? "";
		if (char === "*" && pattern[index + 1] === "*") {
			source += ".*";
			index += 1;
		} else if (char === "*") source += "[^/]*";
		else if (char === "?") source += "[^/]";
		else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${source}/?$`);
};

const ignoresFile = (ignoreText: string, file: string): boolean => {
	let ignored = false;
	for (const raw of ignoreText.split(/\r?\n/)) {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		const negated = line.startsWith("!");
		const pattern = (negated ? line.slice(1) : line)
			.replace(/^\//, "")
			.replace(/^\*\*\//, "");
		if (globToRegExp(pattern).test(file)) ignored = !negated;
	}
	return ignored;
};

const isPublicName = (name: string): boolean =>
	name.endsWith("_PLAIN") ||
	PUBLIC_PREFIXES.some((prefix) => name.startsWith(prefix));

const plaintext = (entry: EnvLine): boolean =>
	entry.value !== "" && !isEncrypted(entry.value);

const names = (entries: readonly EnvLine[]): string[] => [
	...new Set(entries.map((entry) => entry.key)),
];

const firstLine = (entries: readonly EnvLine[]): number | null =>
	entries[0]?.line ?? null;

const secretNames = (): ReadonlySet<string> =>
	new Set([
		"SENLY_WEBHOOK_SECRET",
		...describeProviders().flatMap((provider) =>
			provider.variables
				.filter((variable) => variable.secret)
				.map((variable) => variable.name),
		),
	]);

const catalogNames = (): ReadonlySet<string> =>
	new Set([
		"SENLY_WEBHOOK_SECRET",
		...describeProviders().flatMap((provider) =>
			provider.variables.map((variable) => variable.name),
		),
	]);

const agentFindings = async (cwd: string): Promise<Finding[]> => {
	const saved = await readSavedAgents(cwd).catch(() => []);
	const agents = new Set([...detectAgents(cwd), ...saved]);
	const findings: Finding[] = [];
	if (agents.has("claude")) {
		const before = await readText(join(cwd, CLAUDE_SETTINGS));
		if (before === null || mergeClaudeSettings(before) !== before) {
			findings.push(
				finding("agent_deny_rules_missing", {
					status: "warn",
					file: CLAUDE_SETTINGS,
					message: `${CLAUDE_SETTINGS} lacks the deny entries that keep Claude Code out of env files: ${CLAUDE_DENY.join(", ")}.`,
					next: [
						nextCommand(
							runCommand(runner(), "@senly/cli", ["init", "--agent", "claude"]),
						),
					],
					docs: ENV_DOCS.agents,
				}),
			);
		}
	}
	if (agents.has("cursor")) {
		const before = await readText(join(cwd, CURSORIGNORE));
		if (before === null || appendLines(before, CURSORIGNORE_LINES) !== before) {
			findings.push(
				finding("agent_deny_rules_missing", {
					status: "warn",
					file: CURSORIGNORE,
					message: `${CURSORIGNORE} lacks the lines that keep Cursor out of env files: ${CURSORIGNORE_LINES.join(", ")}.`,
					next: [
						nextCommand(
							runCommand(runner(), "@senly/cli", ["init", "--agent", "cursor"]),
						),
					],
					docs: ENV_DOCS.agents,
				}),
			);
		}
	}
	return findings;
};

export const auditEnvFiles = async (input: {
	cwd: string;
	projectEnv: ProjectEnv;
	env?: NodeJS.ProcessEnv;
}): Promise<Finding[]> => {
	const { cwd, projectEnv } = input;
	const env = input.env ?? process.env;
	const rootFiles = await readdir(cwd).catch(() => []);
	const keyFiles = rootFiles.filter((file) => KEYS_FILE.test(file)).sort();
	const envFiles = rootFiles
		.filter((file) => file.startsWith(".env") && !KEYS_FILE.test(file))
		.sort();
	const parsed = new Map<string, EnvLine[]>();
	for (const file of envFiles) {
		const text = await readText(join(cwd, file));
		if (text !== null) parsed.set(file, parseEnvLines(text));
	}
	const git = await readGit(cwd, [...parsed.keys(), ...keyFiles]);
	const secrets = secretNames();
	const findings: Finding[] = [];

	for (const [file, entries] of parsed) {
		const tracked = git?.tracked.has(file) === true;
		const encrypted = entries.filter((entry) => isEncrypted(entry.value));
		const privateKeys = entries.filter((entry) =>
			entry.key.startsWith(PRIVATE_KEY),
		);
		if (tracked) {
			const leaked = entries.filter(
				(entry) => plaintext(entry) && secrets.has(entry.key),
			);
			if (leaked.length > 0) {
				findings.push(
					finding("plaintext_secret_tracked", {
						status: "fail",
						file,
						line: firstLine(leaked),
						variables: names(leaked),
						message: `${file} is tracked by git and holds plaintext secrets: ${names(leaked).join(", ")}.`,
						next: [nextCommand(["git", "rm", "--cached", file])],
						docs: ENV_DOCS.runbook,
					}),
				);
			}
			const plain = entries.filter(
				(entry) =>
					plaintext(entry) &&
					!secrets.has(entry.key) &&
					!entry.key.startsWith(PRIVATE_KEY) &&
					!isPublicName(entry.key),
			);
			if (plain.length > 0 && file !== ENV_EXAMPLE) {
				findings.push(
					finding("plaintext_tracked", {
						status: "warn",
						file,
						line: firstLine(plain),
						variables: names(plain),
						message: `${file} is tracked by git and holds plaintext values: ${names(plain).join(", ")}.`,
						docs: ENV_DOCS.secrets,
					}),
				);
			}
			if (encrypted.length > 0) {
				findings.push(
					finding("encrypted_env_tracked", {
						status: "warn",
						file,
						message: `${file} holds encrypted values that stay in git history. A leaked private key decrypts every committed version.`,
						docs: ENV_DOCS.runbook,
					}),
				);
			}
		}
		if (privateKeys.length > 0) {
			findings.push(
				finding("private_key_in_env_file", {
					status: "fail",
					file,
					line: firstLine(privateKeys),
					variables: names(privateKeys),
					message: `${file} holds a dotenvx private key: ${names(privateKeys).join(", ")}. Private keys belong in .env.keys or the deployment platform.`,
					docs: ENV_DOCS.encrypted,
				}),
			);
		}
		if (
			encrypted.length > 0 &&
			!entries.some((entry) => entry.key.startsWith("DOTENV_PUBLIC_KEY"))
		) {
			findings.push(
				finding("public_key_missing", {
					status: "warn",
					file,
					line: firstLine(encrypted),
					message: `${file} holds encrypted values and no DOTENV_PUBLIC_KEY line.`,
					docs: ENV_DOCS.encrypted,
				}),
			);
		}
		const references = ENV_FILES.includes(file)
			? entries.filter(
					(entry) =>
						plaintext(entry) &&
						(entry.value.includes("${") || entry.value.includes("$(")),
				)
			: [];
		if (references.length > 0) {
			findings.push(
				finding("unexpanded_reference", {
					status: "warn",
					file,
					line: firstLine(references),
					variables: names(references),
					message: `${file} has values that Senly reads as written, without expanding \${…} or running $(…): ${names(references).join(", ")}.`,
					docs: ENV_DOCS.environments,
				}),
			);
		}
	}

	for (const file of keyFiles) {
		const tracked = git?.tracked.has(file) === true;
		if (tracked || (git !== null && !git.ignored.has(file))) {
			findings.push(
				finding("env_keys_exposed", {
					status: "fail",
					file,
					message: tracked
						? `${file} is tracked by git. Anyone with the repository can decrypt every encrypted env file.`
						: `${file} is not ignored by git, so the next commit can add it.`,
					next: tracked ? [nextCommand(["git", "rm", "--cached", file])] : [],
					docs: ENV_DOCS.runbook,
				}),
			);
		}
		findings.push(
			finding("env_keys_in_workspace", {
				status: "warn",
				file,
				message: `${file} is in the project folder, where any tool or coding agent with file access can read it.`,
				next: [
					nextCommand(
						runCommand(runner(), "@dotenvx/dotenvx", ["native", "up"]),
					),
				],
				docs: ENV_DOCS.encrypted,
			}),
		);
	}

	if (projectEnv.encrypted.length > 0) {
		const dotenvx = hasProjectDotenvx(cwd);
		const keySource =
			keyFiles.length > 0 ||
			Object.keys(env).some(
				(name) => name.startsWith(PRIVATE_KEY) && env[name] !== "",
			);
		const byFile = new Map<string, EnvLine[]>();
		for (const name of projectEnv.encrypted) {
			const file = ENV_FILES.findLast((candidate) =>
				parsed.get(candidate)?.some((entry) => entry.key === name),
			);
			if (file === undefined) continue;
			const entry = parsed.get(file)?.findLast((line) => line.key === name);
			if (entry === undefined) continue;
			byFile.set(file, [...(byFile.get(file) ?? []), entry]);
		}
		for (const [file, entries] of byFile) {
			const sorted = [...entries].sort((a, b) => a.line - b.line);
			const list = names(sorted).join(", ");
			findings.push(
				dotenvx
					? finding("decryption_failed", {
							status: "fail",
							file,
							line: firstLine(sorted),
							variables: names(sorted),
							message: `${list} ${sorted.length === 1 ? "is" : "are"} still encrypted after the project's dotenvx ran.`,
							docs: ENV_DOCS.encrypted,
						})
					: finding("no_key_source", {
							status: "fail",
							file,
							line: firstLine(sorted),
							variables: names(sorted),
							message: keySource
								? `${list} ${sorted.length === 1 ? "is" : "are"} encrypted and @dotenvx/dotenvx is not installed in the project.`
								: `${list} ${sorted.length === 1 ? "is" : "are"} encrypted and no key source was found.`,
							next: [dotenvxRun(file, ["doctor"])],
							docs: ENV_DOCS.encrypted,
						}),
			);
		}
	}

	const catalog = catalogNames();
	const sealed = Object.keys(env)
		.filter((name) => {
			const value = env[name];
			if (value === undefined) return false;
			if (isEncrypted(value)) return !Object.hasOwn(projectEnv.values, name);
			return (
				catalog.has(name) &&
				(value.startsWith("op://") || value.startsWith("bw://"))
			);
		})
		.sort();
	if (sealed.length > 0) {
		findings.push(
			finding("ciphertext_in_process_env", {
				status: "fail",
				variables: sealed,
				message: `The process environment holds unresolved values for ${sealed.join(", ")}.`,
				next: [dotenvxRun(projectEnv.files[0] ?? ".env", ["doctor"])],
				docs: ENV_DOCS.encrypted,
			}),
		);
	}

	if (rootFiles.some((file) => file.startsWith("Dockerfile"))) {
		const dockerignore = await readText(join(cwd, ".dockerignore"));
		if (dockerignore === null || !ignoresFile(dockerignore, ".env.keys")) {
			findings.push(
				finding("dockerignore_missing_keys", {
					status: "warn",
					file: ".dockerignore",
					message:
						".dockerignore lacks .env.keys*, so a Docker build can copy the private keys into the image.",
					docs: ENV_DOCS.deploy,
				}),
			);
		}
	}

	findings.push(...(await agentFindings(cwd)));
	return findings;
};
