import type { ConnectionOptions } from "bullmq";
import { Redis } from "ioredis";

import { isDockerAvailable, startTestContainer } from "./docker-container";

const REDIS_IMAGE = "redis:7-alpine";
const READY_TIMEOUT_MS = 30_000;
const READY_POLL_MS = 250;

export interface TestRedis {
	connection: ConnectionOptions;
	host: string;
	port: number;
	teardown: () => Promise<void>;
}

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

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

	const container = startTestContainer({
		prefix: "senly-test-redis",
		image: REDIS_IMAGE,
		containerPort: 6379,
	});
	const { host, port, remove: removeContainer } = container;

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
