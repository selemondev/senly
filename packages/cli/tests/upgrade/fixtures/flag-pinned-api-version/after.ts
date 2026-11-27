import { createSenly } from "@senly/core";

export const billing = createSenly({
	baseURL: "https://billing.example.com",
	// TODO(senly 2.0.0): API version "2026-08-27" was removed. Update to "2026-11-26" or remove version to use the current version.
	version: "2026-08-27",
	database: pool,
	redis,
});
