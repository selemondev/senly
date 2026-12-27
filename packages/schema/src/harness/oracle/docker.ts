// Only start, readiness and stop are needed, so the Docker CLI replaces an orchestration dependency.
import { execFileSync, spawnSync } from "node:child_process";

// Pinned to release lines so major and LTS changes get reviewed; patch images still advance.
export const POSTGRES_IMAGE = "postgres:18-alpine";
export const MYSQL_IMAGE = "mysql:9.7";

const READY_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 750;

export const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

export const dockerAvailable = (): boolean =>
	spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;

/** Returns why the oracle can't run instead of throwing, so the suite skips with a stated reason. */
export const oracleUnavailableReason = (): string | undefined => {
	if (process.env.SENLY_SCHEMA_ORACLE === "0") {
		return "SENLY_SCHEMA_ORACLE=0";
	}
	if (!dockerAvailable()) return "docker is not available";
	return undefined;
};

export interface Container {
	id: string;
	port: number;
	stop(): void;
}

const docker = (args: string[]): string =>
	execFileSync("docker", args, { encoding: "utf8" }).trim();

const OWNER_LABEL = "senly.test.owner";

const isAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "EPERM";
	}
};

let orphansRemoved = false;

const removeContainersOfDeadOwners = (): void => {
	if (orphansRemoved) return;
	orphansRemoved = true;
	const listed = spawnSync(
		"docker",
		[
			"ps",
			"--filter",
			`label=${OWNER_LABEL}`,
			"--format",
			`{{.ID}} {{.Label "${OWNER_LABEL}"}}`,
		],
		{ encoding: "utf8" },
	);
	if (listed.status !== 0) return;
	const orphans = listed.stdout.split("\n").flatMap((line) => {
		const [id, owner] = line.trim().split(" ");
		return id && owner && !isAlive(Number(owner)) ? [id] : [];
	});
	if (orphans.length > 0) {
		spawnSync("docker", ["kill", ...orphans], { stdio: "ignore" });
	}
};

export const startContainer = async (options: {
	image: string;
	containerPort: number;
	env: Record<string, string>;
	/** Resolves once the server accepts connections. */
	ready: (port: number, containerId: string) => Promise<void>;
	/** Extra arguments after the image name. */
	command?: string[];
}): Promise<Container> => {
	removeContainersOfDeadOwners();
	const args = [
		"run",
		"--rm",
		"-d",
		"--label",
		`${OWNER_LABEL}=${process.pid}`,
		"-p",
		`127.0.0.1::${options.containerPort}`,
	];
	for (const [key, value] of Object.entries(options.env)) {
		args.push("-e", `${key}=${value}`);
	}
	args.push(options.image, ...(options.command ?? []));
	const id = docker(args);

	const stop = (): void => {
		try {
			docker(["kill", id]);
		} catch {
			// Already gone; `--rm` handles the rest.
		}
	};

	let port: number;
	try {
		const [binding = ""] = docker([
			"port",
			id,
			`${options.containerPort}/tcp`,
		]).split("\n");
		port = Number(binding.slice(binding.lastIndexOf(":") + 1));
		if (!Number.isInteger(port) || port <= 0) {
			throw new Error(`unexpected port binding for ${id}: ${binding}`);
		}
	} catch (error) {
		stop();
		throw error;
	}

	const deadline = Date.now() + READY_TIMEOUT_MS;
	let lastError: unknown;
	while (Date.now() < deadline) {
		try {
			await options.ready(port, id);
			return { id, port, stop };
		} catch (error) {
			lastError = error;
			await sleep(READY_POLL_MS);
		}
	}
	stop();
	throw new Error(
		`${options.image} did not become ready within ${READY_TIMEOUT_MS}ms: ${String(lastError)}`,
	);
};
