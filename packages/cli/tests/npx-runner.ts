import { afterEach, beforeEach, vi } from "vitest";

/**
 * Fix lines name the runner that started the CLI, and the test runner itself runs under bun or npm. Pinning npm makes
 * them read `npx @senly/cli ...` in every test of the calling file.
 */
export const useNpxRunner = (): void => {
	beforeEach(() => {
		vi.stubEnv("npm_config_user_agent", "npm/11.0.0 node/v22.12.0");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});
};
