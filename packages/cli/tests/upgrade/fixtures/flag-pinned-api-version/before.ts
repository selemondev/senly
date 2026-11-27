import { createSenly } from "@senly/core";

export const billing = createSenly({
	baseURL: "https://billing.example.com",
	version: "2026-08-27",
	database: pool,
	redis,
});
