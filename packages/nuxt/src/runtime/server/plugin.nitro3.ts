import { definePlugin } from "nitro";
import { useKV } from "nitro/kv";

import { redisMount } from "#senly/settings";

import { startBilling } from "./billing.js";
import { resolveRedis } from "./redis.js";

export default definePlugin(async (app) => {
	if (import.meta.prerender) return;
	const { client, release } = resolveRedis(useKV(), redisMount);
	const close = startBilling({ client: await client, release });
	app.hooks.hook("close", close);
});
