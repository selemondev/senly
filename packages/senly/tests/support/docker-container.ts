import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

export interface TestContainer {
	name: string;
	host: string;
	port: number;
	remove: () => void;
}

const HOST = "127.0.0.1";
const OWNER_LABEL = "senly.test.owner";

const docker = (args: string[]): string =>
	execFileSync("docker", args, { encoding: "utf8" }).trim();

export const isDockerAvailable = (): boolean =>
	spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;

const ownedContainers = new Set<string>();
let cleanupRegistered = false;

const isAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "EPERM";
	}
};

const removeContainers = (names: readonly string[]): void => {
	if (names.length === 0) return;
	spawnSync("docker", ["rm", "-f", "-v", ...names], { stdio: "ignore" });
};

const removeContainersOfDeadOwners = (): void => {
	const listed = spawnSync(
		"docker",
		[
			"ps",
			"-a",
			"--filter",
			`label=${OWNER_LABEL}`,
			"--format",
			`{{.Names}} {{.Label "${OWNER_LABEL}"}}`,
		],
		{ encoding: "utf8" },
	);
	if (listed.status !== 0) return;
	const orphans = listed.stdout.split("\n").flatMap((line) => {
		const [name, owner] = line.trim().split(" ");
		return name && owner && !isAlive(Number(owner)) ? [name] : [];
	});
	removeContainers(orphans);
};

const registerCleanup = (): void => {
	if (cleanupRegistered) return;
	cleanupRegistered = true;
	removeContainersOfDeadOwners();
	process.once("exit", () => removeContainers([...ownedContainers]));
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
		process.once(signal, () => {
			removeContainers([...ownedContainers]);
			ownedContainers.clear();
			process.kill(process.pid, signal);
		});
	}
};

export const startTestContainer = (options: {
	prefix: string;
	image: string;
	containerPort: number;
	env?: Record<string, string>;
	command?: string[];
}): TestContainer => {
	const name = `${options.prefix}-${process.pid}-${randomBytes(4).toString("hex")}`;
	const remove = () => {
		ownedContainers.delete(name);
		spawnSync("docker", ["rm", "-f", "-v", name], { stdio: "ignore" });
	};

	registerCleanup();
	ownedContainers.add(name);
	const args = [
		"run",
		"-d",
		"--name",
		name,
		"--label",
		`${OWNER_LABEL}=${process.pid}`,
	];
	for (const [key, value] of Object.entries(options.env ?? {})) {
		args.push("-e", `${key}=${value}`);
	}
	args.push(
		"-p",
		`${HOST}::${options.containerPort}`,
		options.image,
		...(options.command ?? []),
	);

	try {
		docker(args);
		return {
			name,
			host: HOST,
			port: publishedPort(name, options.containerPort),
			remove,
		};
	} catch (error) {
		remove();
		throw error;
	}
};

const publishedPort = (name: string, containerPort: number): number => {
	const [binding = ""] = docker(["port", name, `${containerPort}/tcp`]).split(
		"\n",
	);
	const port = Number(binding.slice(binding.lastIndexOf(":") + 1));
	if (!Number.isInteger(port) || port <= 0) {
		throw new Error(`Unexpected port binding for ${name}: ${binding}`);
	}
	return port;
};

const SHARED_SERVER_LABEL = "senly.test.shared";

export const ensureSharedServer = (options: {
	image: string;
	containerPort: number;
	dataDir: string;
	env: Record<string, string>;
	command?: string[];
}) => {
	const name = `senly-test-shared-${options.image.replace(/\W/g, "-")}`;
	const running = () =>
		spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", name], {
			encoding: "utf8",
		}).stdout.trim() === "true";
	if (!running()) {
		const args = [
			"run",
			"-d",
			"--rm",
			"--name",
			name,
			"--label",
			SHARED_SERVER_LABEL,
			"--tmpfs",
			options.dataDir,
			"-p",
			`${HOST}::${options.containerPort}`,
		];
		for (const [key, value] of Object.entries(options.env)) {
			args.push("-e", `${key}=${value}`);
		}
		args.push(options.image, ...(options.command ?? []));
		const started = spawnSync("docker", args, { encoding: "utf8" });
		const deadline = Date.now() + 30_000;
		while (started.status !== 0 && !running()) {
			if (Date.now() > deadline) {
				throw new Error(`Could not start ${name}: ${started.stderr.trim()}`);
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
		}
	}
	return { name, host: HOST, port: publishedPort(name, options.containerPort) };
};
