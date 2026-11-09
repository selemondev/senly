import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";

declare const redis: RedisClient;

// @ts-expect-error createSenly throws "Database is required" when database is missing.
const withoutDatabase: SenlyOptions = { redis };
void withoutDatabase;
