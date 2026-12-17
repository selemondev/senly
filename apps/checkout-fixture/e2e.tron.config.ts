import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

import { agents } from "../../tools/e2e/agents";

export default {
	tests: "e2e-tron/**/*.e2e.ts",
	targets: [
		{
			name: "checkout-tron-nile-chromium",
			engine: web({
				browser: "chromium",
				viewport: { width: 1440, height: 900 },
			}),
			app: {
				url: "http://127.0.0.1:4311",
				command: {
					executable: "bun",
					args: ["../studio-fixture/src/wallet-e2e.ts", "--chain=tron_nile"],
					inheritEnv: ["SENLY_TRON_NILE_*"],
					env: { SENLY_STABLECOIN_RESERVATION_SECONDS: "300" },
					log: ".e2e/logs/checkout-tron-nile.log",
					startupTimeout: 180_000,
				},
			},
		},
	],
	agents,
} satisfies E2EConfig;
