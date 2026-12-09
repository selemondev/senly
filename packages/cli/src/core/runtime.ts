import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { CliError } from "./errors";
import { exists } from "./project";
import { cli } from "./runner";

export const RUNTIMES = ["node", "bun"] as const;

export type RuntimeName = (typeof RUNTIMES)[number];

export interface ResolvedRuntime {
	name: RuntimeName;
	source: string;
}

export const REEXEC_ENV = "SENLY_RUNTIME_REEXEC";

const LABELS: Record<RuntimeName, string> = { node: "Node", bun: "Bun" };

const isRuntime = (value: string): value is RuntimeName =>
	RUNTIMES.some((name) => name === value);

export const currentRuntime = (
	versions: { bun?: string; deno?: string } = process.versions,
): RuntimeName | null => {
	if (versions.bun !== undefined) return "bun";
	return versions.deno === undefined ? "node" : null;
};

const named = (raw: string, source: string): ResolvedRuntime => {
	const value = raw.trim().toLowerCase();
	if (isRuntime(value)) return { name: value, source };
	throw new CliError({
		reason: "unknown_runtime",
		message: `Can't use the runtime ${raw}. ${source} names it.`,
		rows: [["Expected", RUNTIMES.join(" or ")]],
		fix: {
			text: "Run it in Node with:",
			command: cli("doctor", "--runtime", "node"),
		},
		data: { value: raw, source },
	});
};

const savedRuntime = async (cwd: string): Promise<string | undefined> => {
	try {
		const saved: { runtime?: unknown } = JSON.parse(
			await readFile(join(cwd, "senly.json"), "utf8"),
		);
		return Object.prototype.toString.call(saved.runtime) === "[object String]"
			? String(saved.runtime)
			: undefined;
	} catch {
		return undefined;
	}
};

export const resolveRuntime = async (input: {
	flag: string | undefined;
	env: NodeJS.ProcessEnv;
	cwd: string;
}): Promise<ResolvedRuntime> => {
	const { flag, env, cwd } = input;
	if (flag !== undefined) return named(flag, "--runtime");
	if (env.SENLY_RUNTIME !== undefined && env.SENLY_RUNTIME !== "")
		return named(env.SENLY_RUNTIME, "SENLY_RUNTIME");
	const saved = await savedRuntime(cwd);
	if (saved !== undefined) return named(saved, "senly.json");
	for (const lockfile of ["bun.lock", "bun.lockb"]) {
		if (await exists(join(cwd, lockfile), "file"))
			return { name: "bun", source: lockfile };
	}
	return { name: "node", source: "default" };
};

export const describeRuntime = (
	runtime: ResolvedRuntime,
	versions: { node: string; bun?: string } = process.versions,
): string => {
	const version = runtime.name === "bun" ? versions.bun : versions.node;
	return `${LABELS[runtime.name]}${version === undefined ? "" : ` ${version}`} (${runtime.source})`;
};

export const withoutRuntimeFlag = (argv: string[]): string[] => {
	const kept: string[] = [];
	for (let index = 0; index < argv.length; index++) {
		const token = argv[index] ?? "";
		if (token === "--") {
			kept.push(...argv.slice(index));
			break;
		}
		if (token === "--runtime") index++;
		else if (!token.startsWith("--runtime=")) kept.push(token);
	}
	return kept;
};

const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export type RuntimeExec = (
	target: RuntimeName,
	argv: string[],
	source: string,
) => Promise<number>;

export const execInRuntime: RuntimeExec = (target, argv, source) =>
	new Promise((resolve, reject) => {
		const other = target === "bun" ? "node" : "bun";
		const child = spawn(target, [process.argv[1] ?? "", ...argv], {
			stdio: "inherit",
			env: { ...process.env, [REEXEC_ENV]: source },
		});
		const forward = (name: NodeJS.Signals) => (): void => {
			child.kill(name);
		};
		const forwarders = FORWARDED.map((name) => [name, forward(name)] as const);
		for (const [name, handler] of forwarders) process.on(name, handler);
		const release = (): void => {
			for (const [name, handler] of forwarders) process.off(name, handler);
		};
		child.on("error", (error: NodeJS.ErrnoException) => {
			release();
			reject(
				error.code === "ENOENT"
					? new CliError({
							reason: "runtime_not_found",
							message: `Couldn't find ${LABELS[target]} on the PATH. The app runs in ${LABELS[target]}.`,
							rows: [["Chosen by", source]],
							fix: {
								text: `Run it in ${LABELS[other]} instead:`,
								command: cli(...withoutRuntimeFlag(argv), "--runtime", other),
							},
							data: { runtime: target, source },
						})
					: error,
			);
		});
		child.on("close", (code, signal) => {
			release();
			resolve(code ?? (signal === null ? 1 : 128));
		});
	});
