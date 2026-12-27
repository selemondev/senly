// Nitro 2 traces static imports but misses the optional drivers Senly loads by name.
import "bullmq";
import "drizzle-orm/node-postgres";
import { defineNitroPlugin, useStorage } from "nitropack/runtime";

import { redisMount } from "#senly/settings";

import { startBilling } from "./billing.js";
import { resolveRedis } from "./redis.js";

export default defineNitroPlugin((app) => {
	if (import.meta.prerender) return;
	const close = startBilling(resolveRedis(useStorage(), redisMount));
	app.hooks.hook("close", close);
});
