import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

import { agents } from "../../tools/e2e/agents";

export default {
	tests: "e2e-server/**/*.e2e.ts",
	targets: [
		{
			name: "checkout-server-chromium",
			engine: web({
				browser: "chromium",
				viewport: { width: 1440, height: 900 },
			}),
			app: {
				url: "http://127.0.0.1:4311",
				command: {
					executable: "bun",
					args: ["../studio-fixture/src/wallet-e2e.ts"],
					log: ".e2e/logs/checkout-server.log",
				},
			},
		},
	],
	agents,
} satisfies E2EConfig;
