import { type BrowserName, web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

import { agents } from "../../tools/e2e/agents";

function resolveBrowser(value: string | undefined): BrowserName {
	if (value === "firefox" || value === "webkit") return value;
	return "chromium";
}

const browser = resolveBrowser(process.env.E2E_BROWSER);

export default {
	tests: "e2e/**/*.e2e.ts",
	targets: [
		{
			name: `checkout-${browser}`,
			engine: web({
				browser,
				viewport: { width: 1440, height: 900 },
			}),
			app: {
				url: "http://127.0.0.1:4310",
				command: {
					executable: "bunx",
					args: [
						"vite",
						"--host",
						"127.0.0.1",
						"--port",
						"4310",
						"--strictPort",
					],
					log: ".e2e/logs/checkout-fixture.log",
				},
			},
		},
	],
	agents,
} satisfies E2EConfig;
