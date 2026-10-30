import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, vi } from "vitest";

const TELEMETRY_ENV_KEYS = [
	"DO_NOT_TRACK",
	"SENLY_TELEMETRY",
	"SENLY_TELEMETRY_ID",
	"SENLY_TELEMETRY_DEBUG",
	"SENLY_TELEMETRY_ENDPOINT",
	"VITEST",
	"JEST_WORKER_ID",
	"APPDATA",
] as const;

/** Gives each test an empty config directory and an environment with no opt-out set. */
export function useCleanTelemetryEnv(): { readonly dir: string } {
	const state = { dir: "" };
	beforeEach(() => {
		state.dir = mkdtempSync(join(tmpdir(), "senly-telemetry-"));
		for (const key of TELEMETRY_ENV_KEYS) vi.stubEnv(key, undefined);
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("XDG_CONFIG_HOME", state.dir);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		rmSync(state.dir, { recursive: true, force: true });
	});
	return state;
}
