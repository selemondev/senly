import { randomUUID } from "node:crypto";

import type { PublicLogger } from "@senly/logger";
import * as z from "zod";

import { now } from "@/core/context/clock";
import type { ProviderRegistry } from "@/core/payments/provider-registry";
import { getRedis } from "@/core/redis";
import type { RedisClient } from "@/core/types/redis";

import {
	WORKER_HEARTBEAT_REFRESH_MS,
	WORKER_HEARTBEAT_TTL_MS,
} from "./thresholds";

export interface WorkerHeartbeatTarget {
	readonly provider: string;
	readonly network: string;
	readonly slug: string;
}

const heartbeatMapSchema = z.record(z.string(), z.number().finite());
const heartbeatTokenSchema = z.string().min(1);

export const workerHeartbeatKey = (provider: string, slug: string): string =>
	`worker:heartbeat:${provider.toLowerCase()}:${slug.toLowerCase()}`;

export const listHeartbeatTargets = (
	paymentRegistry: ProviderRegistry,
): readonly WorkerHeartbeatTarget[] => {
	const targets: WorkerHeartbeatTarget[] = [];
	for (const providerId of paymentRegistry.ids()) {
		const adapter = paymentRegistry.adapter(providerId);
		for (const network of adapter.describe().networks) {
			targets.push({
				provider: adapter.id,
				network: network.id,
				slug: network.slug,
			});
		}
	}
	return targets;
};

export const getOptionalRedis = (): RedisClient | null => {
	try {
		return getRedis();
	} catch {
		return null;
	}
};

export const hasWorkerHeartbeat = async (
	redis: RedisClient | null | undefined,
	provider: string,
	slug: string,
): Promise<boolean> => {
	if (!redis) return false;
	const key = workerHeartbeatKey(provider, slug);
	const nowMs = now().getTime();
	try {
		if (redis.heartbeatActive) {
			return await redis.heartbeatActive(key, nowMs);
		}
		const raw = await redis.get<string | Record<string, number>>(key);
		if (raw === null) return false;
		const parsedMap = heartbeatMapSchema.safeParse(raw);
		if (parsedMap.success) {
			return Object.values(parsedMap.data).some(
				(expiresAtMs) => expiresAtMs > nowMs,
			);
		}
		return heartbeatTokenSchema.safeParse(raw).success;
	} catch {
		return false;
	}
};

const writeFallbackHeartbeat = async (
	redis: RedisClient,
	key: string,
	instanceId: string,
	nowMs: number,
	expiresAtMs: number,
	ttlMs: number,
): Promise<void> => {
	const raw = await redis.get<Record<string, number>>(key);
	const parsed = heartbeatMapSchema.safeParse(raw);
	const next: Record<string, number> = {};
	if (parsed.success) {
		for (const [id, exp] of Object.entries(parsed.data)) {
			if (exp > nowMs) next[id] = exp;
		}
	}
	next[instanceId] = expiresAtMs;
	await redis.set(key, next, ttlMs);
};

const removeFallbackHeartbeat = async (
	redis: RedisClient,
	key: string,
	instanceId: string,
	nowMs: number,
): Promise<void> => {
	const raw = await redis.get<Record<string, number>>(key);
	const parsed = heartbeatMapSchema.safeParse(raw);
	if (!parsed.success) {
		if (redis.delIfValue) {
			await redis.delIfValue(key, instanceId);
		} else {
			await redis.del(key);
		}
		return;
	}
	const remaining: Record<string, number> = {};
	let maxExpiresAtMs = 0;
	for (const [id, exp] of Object.entries(parsed.data)) {
		if (id === instanceId || exp <= nowMs) continue;
		remaining[id] = exp;
		if (exp > maxExpiresAtMs) maxExpiresAtMs = exp;
	}
	if (Object.keys(remaining).length === 0) {
		await redis.del(key);
		return;
	}
	await redis.set(key, remaining, Math.max(1, maxExpiresAtMs - nowMs));
};

export const startWorkerHeartbeats = async (input: {
	readonly redis: RedisClient;
	readonly paymentRegistry: ProviderRegistry;
	readonly logger?: PublicLogger;
	readonly ttlMs?: number;
	readonly refreshMs?: number;
}): Promise<() => Promise<void>> => {
	const ttlMs = input.ttlMs ?? WORKER_HEARTBEAT_TTL_MS;
	const refreshMs = input.refreshMs ?? WORKER_HEARTBEAT_REFRESH_MS;
	const instanceId = randomUUID();
	const targets = listHeartbeatTargets(input.paymentRegistry);
	if (targets.length === 0) {
		return async () => {};
	}

	let stopped = false;

	const beat = async (): Promise<void> => {
		if (stopped) return;
		const nowMs = now().getTime();
		const expiresAtMs = nowMs + ttlMs;
		await Promise.all(
			targets.map(async (target) => {
				const key = workerHeartbeatKey(target.provider, target.slug);
				try {
					if (input.redis.heartbeatSet) {
						await input.redis.heartbeatSet(key, instanceId, expiresAtMs, ttlMs);
					} else {
						await writeFallbackHeartbeat(
							input.redis,
							key,
							instanceId,
							nowMs,
							expiresAtMs,
							ttlMs,
						);
					}
				} catch (error) {
					input.logger?.warn("Worker heartbeat refresh failed", {
						domain: "payment",
						action: "worker.heartbeat_refresh",
						outcome: "degraded",
						provider: { provider: target.provider },
						details: {
							network: target.network,
							slug: target.slug,
							heartbeat_ttl_ms: ttlMs,
							error: error instanceof Error ? error.message : String(error),
						},
					});
				}
			}),
		);
	};

	await beat();
	const timer = setInterval(() => {
		void beat();
	}, refreshMs);
	timer.unref?.();

	return async () => {
		if (stopped) return;
		stopped = true;
		clearInterval(timer);
		const nowMs = now().getTime();
		await Promise.all(
			targets.map(async (target) => {
				const key = workerHeartbeatKey(target.provider, target.slug);
				try {
					if (input.redis.heartbeatDel) {
						await input.redis.heartbeatDel(key, instanceId);
					} else {
						await removeFallbackHeartbeat(input.redis, key, instanceId, nowMs);
					}
				} catch {
					// Best-effort cleanup; TTL expires the key if Redis is unreachable at shutdown.
				}
			}),
		);
	};
};
