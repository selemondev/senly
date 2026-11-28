import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

import { agents } from "../../tools/e2e/agents";

const forwardedEnv = {
	NODE_ENV: process.env.NODE_ENV ?? "development",
	...Object.fromEntries(
		["DATABASE_URL", "REDIS_URL"].flatMap((name) => {
			const value = process.env[name];
			return value === undefined ? [] : [[name, value] as const];
		}),
	),
};

export default {
	tests: "e2e/**/*.e2e.ts",
	targets: [
		{
			name: "studio",
			engine: web({ viewport: { width: 1440, height: 900 } }),
			app: {
				url: "http://127.0.0.1:4993",
				command: {
					executable: "bun",
					args: [
						"packages/studio/src/cli.ts",
						"./apps/studio-fixture/src/senly.ts",
						"--no-open",
						"--port",
						"4993",
					],
					cwd: "../..",
					env: forwardedEnv,
					log: ".e2e/logs/studio.log",
				},
			},
		},
	],
	agents,
} satisfies E2EConfig;
