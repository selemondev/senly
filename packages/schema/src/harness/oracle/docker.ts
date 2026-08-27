/**
 * Start throwaway PostgreSQL and MySQL containers with the Docker CLI. The
 * harness needs only start, readiness, and stop operations, so an orchestration
 * dependency would add no behavior.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:net";

// Explicit release lines make major and LTS selection reviewable. Patch images
// can advance within each configured line.
export const POSTGRES_IMAGE = "postgres:18-alpine";
export const MYSQL_IMAGE = "mysql:9.7";

const READY_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 750;

export const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

export const dockerAvailable = (): boolean =>
	spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;

/**
 * Why the oracle cannot run, or `undefined` when it can.
 *
 * Returned rather than thrown so the suite can skip with a stated reason. A
 * silently skipped oracle is indistinguishable from a passing one, which is the
 * failure mode worth designing and keeping out.
 */
export const oracleUnavailableReason = (): string | undefined => {
	if (process.env.SENLY_SCHEMA_ORACLE === "0") {
		return "SENLY_SCHEMA_ORACLE=0";
	}
	if (!dockerAvailable()) return "docker is not available";
	return undefined;
};

export const freePort = async (): Promise<number> =>
	new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (typeof address === "string" || address === null) {
				server.close();
				reject(new Error("could not determine a free port"));
				return;
			}
			const { port } = address;
			server.close(() => resolve(port));
		});
	});

export interface Container {
	id: string;
	port: number;
	stop(): void;
}

const docker = (args: string[]): string =>
	execFileSync("docker", args, { encoding: "utf8" }).trim();

export const startContainer = async (options: {
	image: string;
	port: number;
	containerPort: number;
	env: Record<string, string>;
	/** Resolves once the server accepts connections. */
	ready: (port: number) => Promise<void>;
	/** Extra arguments after the image name. */
	command?: string[];
}): Promise<Container> => {
	const args = [
		"run",
		"--rm",
		"-d",
		"-p",
		`${options.port}:${options.containerPort}`,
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

	const deadline = Date.now() + READY_TIMEOUT_MS;
	let lastError: unknown;
	while (Date.now() < deadline) {
		try {
			await options.ready(options.port);
			return { id, port: options.port, stop };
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
