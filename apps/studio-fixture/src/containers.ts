/**
 * Long-lived container lifecycle for the Studio fixture.
 *
 * The Senly test harnesses (`packages/senly/tests/support/pg-harness.ts`,
 * `redis-harness.ts`) spin up throwaway containers on random ports and delete
 * them per suite. The fixture wants the opposite lifecycle from the same
 * shape: two named containers on fixed, deliberately non-default host ports,
 * with the Postgres data in a named volume so seeded rows survive `down`/`up`.
 */
import { execFileSync, spawnSync } from "node:child_process";

const POSTGRES_IMAGE = "postgres:16-alpine";
const REDIS_IMAGE = "redis:7-alpine";

const POSTGRES_CONTAINER = "senly-studio-fixture-pg";
const REDIS_CONTAINER = "senly-studio-fixture-redis";
const POSTGRES_VOLUME = "senly-studio-fixture-pgdata";

/** Non-default host ports so the fixture never collides with a local service. */
export const POSTGRES_PORT = 55_432;
export const REDIS_PORT = 56_379;

const POSTGRES_PASSWORD = "senly";
const POSTGRES_DB = "senly_studio";

export const POSTGRES_URL = `postgres://postgres:${POSTGRES_PASSWORD}@127.0.0.1:${POSTGRES_PORT}/${POSTGRES_DB}`;
export const REDIS_URL = `redis://127.0.0.1:${REDIS_PORT}`;

const READY_TIMEOUT_MS = 60_000;
const READY_POLL_MS = 500;

const docker = (args: string[]): string =>
	execFileSync("docker", args, { encoding: "utf8" }).trim();

const assertDockerAvailable = (): void => {
	if (spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0) {
		return;
	}
	throw new Error(
		"Docker is not available (or this shell's session has no docker group). " +
			"Start Docker and retry.",
	);
};

/** "running", "exited", … or null when no container by that name exists. */
const containerState = (name: string): string | null => {
	const result = spawnSync(
		"docker",
		["inspect", "-f", "{{.State.Status}}", name],
		{ encoding: "utf8" },
	);
	if (result.status !== 0) {
		return null;
	}
	return result.stdout.trim();
};

/**
 * Bring one container up without disturbing it when it is already up: reuse a
 * running container, restart a stopped one, create it only when absent.
 */
const ensureContainer = (name: string, runArgs: string[]): void => {
	const state = containerState(name);
	if (state === "running") {
		return;
	}
	if (state === null) {
		docker(["run", "-d", "--name", name, ...runArgs]);
		return;
	}
	docker(["start", name]);
};

const waitFor = async (label: string, probe: string[]): Promise<void> => {
	const deadline = Date.now() + READY_TIMEOUT_MS;
	let lastOutput = "";
	while (Date.now() < deadline) {
		const result = spawnSync("docker", probe, { encoding: "utf8" });
		if (result.status === 0) {
			return;
		}
		lastOutput = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
		const delay = Promise.withResolvers<void>();
		setTimeout(delay.resolve, READY_POLL_MS);
		await delay.promise;
	}
	throw new Error(
		`${label} did not become ready in ${READY_TIMEOUT_MS}ms: ${lastOutput}`,
	);
};

/** Start both containers and return only once each answers a real probe. */
export const startContainers = async (): Promise<void> => {
	assertDockerAvailable();

	ensureContainer(POSTGRES_CONTAINER, [
		"-e",
		`POSTGRES_PASSWORD=${POSTGRES_PASSWORD}`,
		"-e",
		`POSTGRES_DB=${POSTGRES_DB}`,
		"-p",
		`127.0.0.1:${POSTGRES_PORT}:5432`,
		"-v",
		`${POSTGRES_VOLUME}:/var/lib/postgresql/data`,
		POSTGRES_IMAGE,
	]);
	ensureContainer(REDIS_CONTAINER, [
		"-p",
		`127.0.0.1:${REDIS_PORT}:6379`,
		REDIS_IMAGE,
		"redis-server",
		"--save",
		"",
		"--appendonly",
		"no",
	]);

	await waitFor("Postgres", [
		"exec",
		POSTGRES_CONTAINER,
		"pg_isready",
		"-U",
		"postgres",
		"-d",
		POSTGRES_DB,
	]);
	await waitFor("Redis", ["exec", REDIS_CONTAINER, "redis-cli", "ping"]);
};

/**
 * Remove both containers. The Postgres volume is deliberately left behind so
 * `up` after `down` still has the seeded rows; `docker volume rm` is the
 * explicit way to throw the data away.
 */
export const stopContainers = (): void => {
	assertDockerAvailable();
	for (const name of [POSTGRES_CONTAINER, REDIS_CONTAINER]) {
		spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
	}
};

if (import.meta.main) {
	const command = process.argv[2];
	if (command === "up") {
		await startContainers();
		console.log(`postgres  ${POSTGRES_URL}`);
		console.log(`redis     ${REDIS_URL}`);
	} else if (command === "down") {
		stopContainers();
		console.log(
			`removed ${POSTGRES_CONTAINER} and ${REDIS_CONTAINER} (volume ${POSTGRES_VOLUME} kept)`,
		);
	} else {
		console.error("usage: bun src/containers.ts <up|down>");
		process.exit(1);
	}
}
