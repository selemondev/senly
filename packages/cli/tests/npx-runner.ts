import { afterEach, beforeEach, vi } from "vitest";

export const useNpxRunner = (): void => {
	beforeEach(() => {
		vi.stubEnv("npm_config_user_agent", "npm/11.0.0 node/v22.12.0");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});
};
