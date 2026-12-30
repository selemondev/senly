import { createSenly } from "@senlys/core";
import { cloudflare } from "@senlys/core/plugins";
import { daraja } from "@senlys/provider/daraja";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { pool, redis } from "./db";

export const billing = createSenly({
	version: "2026-12-27",
	appName: "Acme",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	mode: "test",
	providers: [daraja()],
	plugins: [cloudflare({ hostname: "studio.acme.dev" })],
});
