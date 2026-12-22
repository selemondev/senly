import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

import { agents } from "../../tools/e2e/agents";

export default {
	targets: [
		{
			name: "nuxt",
			engine: web({ viewport: { width: 390, height: 844 } }),
			app: {
				url: "http://127.0.0.1:0",
				command: {
					executable: "bun",
					args: ["tests/serve.ts", "{port}"],
					log: ".e2e/logs/app.log",
				},
			},
		},
	],
	agents,
} satisfies E2EConfig;
