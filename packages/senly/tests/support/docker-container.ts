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
		const [binding = ""] = docker([
			"port",
			name,
			`${options.containerPort}/tcp`,
		]).split("\n");
		const port = Number(binding.slice(binding.lastIndexOf(":") + 1));
		if (!Number.isInteger(port) || port <= 0) {
			throw new Error(`Unexpected port binding for ${name}: ${binding}`);
		}
		return { name, host: HOST, port, remove };
	} catch (error) {
		remove();
		throw error;
	}
};
