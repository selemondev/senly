import { createSenly } from "@senly/core";

export const billing = createSenly({
	baseURL: "https://billing.example.com",
	database: pool,
	redis,
});
