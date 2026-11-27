import { createSenly } from "@senly/core";

export const billing = createSenly({
	baseURL: "https://billing.example.com",
	database: pool,
	redis,
	secret: "whsec_fixture_secret_value_1234567890",
});
