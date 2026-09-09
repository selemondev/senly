/**
 * Disposable Redis harness for BullMQ integration tests — the Redis counterpart of
 * `pg-harness.ts`. Spins a throwaway `redis:7-alpine` container, waits until it answers
 * PING, and hands back a BullMQ-ready connection plus a teardown. Mirrors the Postgres
 * harness's shape and lifecycle so queue tests read the same way as adapter tests.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

import type { ConnectionOptions } from "bullmq";
import { Redis } from "ioredis";

const REDIS_IMAGE = "redis:7-alpine";
const READY_TIMEOUT_MS = 30_000;
const READY_POLL_MS = 250;

export interface TestRedis {
	/** BullMQ connection options bound to the throwaway container. */
	connection: ConnectionOptions;
	host: string;
	port: number;
	/** Stop and remove the container. */
	teardown: () => Promise<void>;
}

const docker = (args: string[]): string =>
	execFileSync("docker", args, { encoding: "utf8" }).trim();

const isDockerAvailable = (): boolean =>
	spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

const randomPort = (): number =>
	20_000 + (randomBytes(2).readUInt16BE(0) % 20_000);

/** Returns why the harness cannot run (no Docker), or null when it can. */
export const redisUnavailableReason = (): string | null =>
	isDockerAvailable() ? null : "Docker is not available";

const waitForReady = async (host: string, port: number): Promise<void> => {
	const deadline = Date.now() + READY_TIMEOUT_MS;
	let lastError: unknown;
	while (Date.now() < deadline) {
		const probe = new Redis({
			host,
			port,
			lazyConnect: true,
			maxRetriesPerRequest: 1,
			retryStrategy: () => null,
		});
		try {
			await probe.connect();
			const pong = await probe.ping();
			probe.disconnect();
			if (pong === "PONG") return;
		} catch (error) {
			lastError = error;
			probe.disconnect();
			await sleep(READY_POLL_MS);
		}
	}
	throw new Error(
		`Redis container did not become ready in ${READY_TIMEOUT_MS}ms: ${String(lastError)}`,
	);
};

export const createTestRedis = async (): Promise<TestRedis> => {
	if (!isDockerAvailable()) {
		throw new Error("Docker is not available; cannot start a test Redis.");
	}

	const containerName = `senly-test-redis-${process.pid}-${randomBytes(4).toString("hex")}`;
	const host = "127.0.0.1";
	const port = randomPort();

	docker([
		"run",
		"-d",
		"--name",
		containerName,
		"-p",
		`${host}:${port}:6379`,
		REDIS_IMAGE,
	]);

	const removeContainer = () => {
		spawnSync("docker", ["rm", "-f", containerName], { stdio: "ignore" });
	};

	try {
		await waitForReady(host, port);
	} catch (error) {
		removeContainer();
		throw error;
	}

	return {
		connection: { host, port },
		host,
		port,
		teardown: async () => {
			removeContainer();
		},
	};
};
