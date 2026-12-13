import { createSenly } from "@senly/core";

export const billing = createSenly({
	version: "2026-11-26",
	database: pool,
	redis,
});
