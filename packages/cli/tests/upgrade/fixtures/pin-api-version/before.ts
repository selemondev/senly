import { createSenly } from "@senly/core";

export const billing = createSenly({
	database: pool,
	redis,
});
