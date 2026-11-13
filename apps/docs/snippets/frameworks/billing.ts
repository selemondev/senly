import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { Pool } from "pg";

export const billing = createSenly({
	appName: "Acme",
	basePath: "/api/billing",
	trustedIpHeaders: ["x-forwarded-for"],
	database: new Pool({ connectionString: process.env.DATABASE_URL }),
	redis: ioRedisAdapter({ client: new Redis(process.env.REDIS_URL!) }),
});
