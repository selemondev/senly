import { vi } from "vitest";

export const stubDarajaCollectEnv = (shortCode = "600000"): void => {
	vi.stubEnv("DARAJA_CONSUMER_KEY", "consumer-key");
	vi.stubEnv("DARAJA_CONSUMER_SECRET", "consumer-secret");
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", shortCode);
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
};
