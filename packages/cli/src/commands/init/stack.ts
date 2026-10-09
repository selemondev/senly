/** The databases init can write a billing file for. */
export const DATABASE_IDS = ["postgres", "mysql"] as const;
export type DatabaseId = (typeof DATABASE_IDS)[number];

export const DATABASE_LABELS: Record<DatabaseId, string> = {
	postgres: "PostgreSQL",
	mysql: "MySQL",
};

export const isDatabaseId = (value: unknown): value is DatabaseId =>
	typeof value === "string" &&
	(DATABASE_IDS as readonly string[]).includes(value);

/** The Redis clients @senly/redis ships adapters for. */
export const REDIS_IDS = ["ioredis", "upstash"] as const;
export type RedisId = (typeof REDIS_IDS)[number];

export const REDIS_LABELS: Record<RedisId, string> = {
	ioredis: "ioredis",
	upstash: "Upstash",
};

export const isRedisId = (value: unknown): value is RedisId =>
	typeof value === "string" && (REDIS_IDS as readonly string[]).includes(value);
