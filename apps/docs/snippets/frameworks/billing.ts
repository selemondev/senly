import { createSenly } from "@senlys/core";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { Pool } from "pg";

export const billing = createSenly({
	version: "2026-11-26",
	appName: "Acme",
	basePath: "/api/billing",
	trustedIpHeaders: ["x-forwarded-for"],
	database: new Pool({ connectionString: process.env.DATABASE_URL }),
	redis: ioRedisAdapter({ client: new Redis(process.env.REDIS_URL!) }),
});
