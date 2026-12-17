import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

export interface TestTlsRedis extends TestRedis {
	ca: string;
	servername: string;
}

const TLS_SERVERNAME = "localhost";

interface SelfSignedCertificate {
	cert: string;
	key: string;
}

const selfSignedCertificate = (): SelfSignedCertificate => {
	const directory = mkdtempSync(join(tmpdir(), "senly-redis-tls-"));
	try {
		execFileSync(
			"openssl",
			[
				"req",
				"-x509",
				"-newkey",
				"rsa:2048",
				"-nodes",
				"-keyout",
				join(directory, "key.pem"),
				"-out",
				join(directory, "cert.pem"),
				"-days",
				"2",
				"-subj",
				`/CN=${TLS_SERVERNAME}`,
				"-addext",
				`subjectAltName=DNS:${TLS_SERVERNAME},IP:127.0.0.1`,
			],
			{ stdio: "ignore" },
		);
		return {
			cert: readFileSync(join(directory, "cert.pem"), "utf8"),
			key: readFileSync(join(directory, "key.pem"), "utf8"),
		};
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
};

export const createTestTlsRedis = async (): Promise<TestTlsRedis> => {
	if (!isDockerAvailable()) {
		throw new Error("Docker is not available; cannot start a test Redis.");
	}
	const { cert, key } = selfSignedCertificate();
	const container = startTestContainer({
		prefix: "senly-test-redis-tls",
		image: REDIS_IMAGE,
		containerPort: 6379,
		env: { TLS_CERT: cert, TLS_KEY: key },
		command: [
			"sh",
			"-c",
			'printf "%s" "$TLS_CERT" > /tmp/cert.pem && printf "%s" "$TLS_KEY" > /tmp/key.pem && exec redis-server --port 0 --tls-port 6379 --tls-cert-file /tmp/cert.pem --tls-key-file /tmp/key.pem --tls-ca-cert-file /tmp/cert.pem --tls-auth-clients no --appendonly no',
		],
	});
	const { host, port, remove: removeContainer } = container;
	const tls = { ca: cert, servername: TLS_SERVERNAME };

	try {
		const deadline = Date.now() + READY_TIMEOUT_MS;
		let lastError: unknown;
		for (;;) {
			const probe = new Redis({
				host,
				port,
				tls,
				lazyConnect: true,
				maxRetriesPerRequest: 1,
				retryStrategy: () => null,
			});
			try {
				await probe.connect();
				const pong = await probe.ping();
				probe.disconnect();
				if (pong === "PONG") break;
			} catch (error) {
				lastError = error;
				probe.disconnect();
			}
			if (Date.now() >= deadline) {
				throw new Error(
					`TLS Redis container did not become ready in ${READY_TIMEOUT_MS}ms: ${String(lastError)}`,
				);
			}
			await sleep(READY_POLL_MS);
		}
	} catch (error) {
		removeContainer();
		throw error;
	}

	return {
		connection: { host, port, tls },
		host,
		port,
		ca: cert,
		servername: TLS_SERVERNAME,
		teardown: async () => {
			removeContainer();
		},
	};
};
