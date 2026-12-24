import { randomUUID } from "node:crypto";

import { isString, isUUID } from "./checkpoint";
import { InvalidCheckpointError } from "./errors";
import type { LeasedIngestionStore, StoredCheckpoint } from "./types";

type RedisConnection<Reply> = {
	eval(script: string, keys: number, ...args: string[]): Promise<Reply>;
};

const catalog = "senly:ingestion:catalog";

const registryKey = "senly:ingestion:registered";

const provision = `
if redis.call("EXISTS", KEYS[1], KEYS[2]) ~= 0 then return 0 end
redis.call("HSET", KEYS[2], "id", ARGV[1])
return redis.call("HSET", KEYS[1], "id", ARGV[1])
`;

const guard = `
local registry, key, lease = KEYS[1], KEYS[2], KEYS[3]
local id, token, ttl = ARGV[1], ARGV[2], ARGV[3]
if redis.call("HGET", registry, "id") ~= id or redis.call("HGET", KEYS[4], "id") ~= id then return -1 end
local owner = redis.call("GET", lease)
`;

const snapshot = `
local head = redis.call("HGET", registry, key)
if redis.call("HGET", KEYS[4], key) ~= head then return -1 end
local copy = redis.call("HGET", registry, "copy:" .. key)
local revision = redis.call("HGET", key, "revision")
local value = redis.call("HGET", key, "value")
if not head then
  if copy or redis.call("HEXISTS", registry, "prior:" .. key) == 1 or
     redis.call("EXISTS", key) == 1 then return -1 end
elseif not copy or copy == "" or head == "" then
  return -1
elseif redis.call("EXISTS", key) == 1 and (revision ~= head or value ~= copy) then
  return -1
end
`;

const claim =
	guard +
	`
if owner then return 0 end
` +
	snapshot +
	`
redis.call("SET", lease, token, "PX", ttl)
if not head then return {} end
return {head, copy}
`;

const update =
	guard +
	`
if owner ~= token then return 0 end
` +
	snapshot +
	`
local expected, expectedValue, nextRevision, nextValue = ARGV[4], ARGV[5], ARGV[6], ARGV[7]
if head == nextRevision then
  if copy ~= nextValue then return 0 end
elseif (head or "") ~= expected then
  return 0
elseif (copy or "") ~= expectedValue then
  return -1
else
  if head then
    redis.call("HSET", registry, "prior:" .. key, head .. ":" .. copy)
  end
  redis.call("HSET", registry, key, nextRevision, "copy:" .. key, nextValue)
  redis.call("HSET", KEYS[4], key, nextRevision)
end
redis.call("HSET", key, "revision", nextRevision, "value", nextValue)
redis.call("PEXPIRE", lease, ttl)
return 1
`;

const renew =
	guard +
	`
if owner ~= token then return 0 end
return redis.call("PEXPIRE", lease, ttl)
`;

const release = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call("DEL", KEYS[1])
`;

async function redisReply<Reply>(command: Promise<Reply>): Promise<Reply> {
	try {
		const result = await command;
		if (result === -1)
			throw new InvalidCheckpointError("Redis checkpoint or catalog mismatch");
		return result;
	} catch (error) {
		if (error instanceof Error && /^WRONGTYPE\b/.test(error.message)) {
			throw new InvalidCheckpointError("Unexpected Redis checkpoint type", {
				cause: error,
			});
		}
		throw error;
	}
}

function committed<Reply>(result: Reply) {
	if (result !== 0 && result !== 1)
		throw new Error("Invalid Redis checkpoint result");
	return result === 1;
}

/** Provision a new catalog once and keep its ID outside Redis. */
export async function initializeRedisStore<Reply>(
	redis: RedisConnection<Reply>,
): Promise<string> {
	const id = randomUUID();
	if (
		!committed(
			await redisReply(redis.eval(provision, 2, catalog, registryKey, id)),
		)
	) {
		throw new Error("The Redis ingestion catalog already exists");
	}
	return id;
}

export interface RedisStoreOptions {
	/** Store ID returned by `initializeRedisStore` and kept outside Redis. */
	readonly storeId: string;
	/** Per-series lease duration in milliseconds, an integer from `100` to `2147483647` with a default of `30000`. */
	readonly leaseMs?: number;
	/** Marks acknowledged writes as durable across restarts and failover, with a default of `false`. */
	readonly durable?: boolean;
}

/** Creates a leased Redis checkpoint store for counter and gauge series with a provisioned `storeId`. */
export function redisStore<Reply>(
	redis: RedisConnection<Reply>,
	{ storeId, leaseMs = 30_000, durable = false }: RedisStoreOptions,
): LeasedIngestionStore {
	if (!isUUID(storeId))
		throw new TypeError("Use the store ID returned by initializeRedisStore");
	if (
		!Number.isSafeInteger(leaseMs) ||
		leaseMs < 100 ||
		leaseMs > 2_147_483_647
	)
		throw new RangeError(
			"leaseMs must be an integer between 100 and 2147483647",
		);
	return {
		durable,
		storeId,
		async acquire(key) {
			const token = randomUUID();
			const lease = key + ":lease";
			const execute = (script: string, ...args: string[]) =>
				redisReply(
					redis.eval(
						script,
						4,
						catalog,
						key,
						lease,
						registryKey,
						storeId,
						token,
						String(leaseMs),
						...args,
					),
				);
			const result = await execute(claim);
			if (result === 0) return null;
			if (!Array.isArray(result))
				throw new Error("Invalid Redis lease response");
			let checkpoint: StoredCheckpoint | null = null;
			if (result.length) {
				const [revision, value] = result;
				if (
					result.length !== 2 ||
					!isUUID(revision) ||
					!isString(value) ||
					!value
				)
					throw new InvalidCheckpointError("Incomplete Redis checkpoint");
				checkpoint = { revision, value };
			}
			return {
				checkpoint,
				renewEveryMs: Math.floor(leaseMs / 3),
				renew: async () => committed(await execute(renew)),
				async release() {
					await redisReply(redis.eval(release, 1, lease, token));
				},
				compareAndSwap: async (expected, next) =>
					committed(
						await execute(
							update,
							expected?.revision ?? "",
							expected?.value ?? "",
							next.revision,
							next.value,
						),
					),
			};
		},
	};
}
