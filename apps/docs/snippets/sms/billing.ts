import { createSenly } from "@senlys/core";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { pool, redis } from "../db";
import { sms } from "./africas-talking";

export const billing = createSenly({
	version: "2026-12-27",
	baseURL: "https://billing.acme.example",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	sms,
	smsWriters: {
		invoicePaid(_data, { defaults }) {
			return defaults.text;
		},
	},
});
