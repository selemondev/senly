import { createSenly } from "@/core/init";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";

declare const redis: RedisClient;
declare const database: SenlyOptions["database"];

// @ts-expect-error createSenly throws "Database is required" when database is missing.
const withoutDatabase: SenlyOptions = { version: "2026-11-26", redis };
void withoutDatabase;

createSenly({ version: "2026-11-26", database, redis });
// @ts-expect-error version is required
createSenly({ database, redis });
