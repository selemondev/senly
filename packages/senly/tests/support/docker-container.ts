import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

export interface TestContainer {
	name: string;
	host: string;
	port: number;
	remove: () => void;
}

const HOST = "127.0.0.1";

const docker = (args: string[]): string =>
	execFileSync("docker", args, { encoding: "utf8" }).trim();

export const isDockerAvailable = (): boolean =>
	spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;

/**
 * Starts a detached container with `containerPort` published on a host port
 * Docker picks, so parallel test files never race for the same port.
 */
export const startTestContainer = (options: {
	prefix: string;
	image: string;
	containerPort: number;
	env?: Record<string, string>;
}): TestContainer => {
	const name = `${options.prefix}-${process.pid}-${randomBytes(4).toString("hex")}`;
	const remove = () => {
		spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
	};

	const args = ["run", "-d", "--name", name];
	for (const [key, value] of Object.entries(options.env ?? {})) {
		args.push("-e", `${key}=${value}`);
	}
	args.push("-p", `${HOST}::${options.containerPort}`, options.image);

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
