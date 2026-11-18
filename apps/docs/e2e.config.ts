import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

import { agents } from "../../tools/e2e/agents";

// Tests run against the production build (`bun run build` first); the dev server is too slow to boot per run.
export default {
	targets: [
		{
			name: "docs",
			engine: web({ viewport: { width: 1440, height: 900 } }),
			app: {
				url: "http://127.0.0.1:0",
				command: {
					executable: "bun",
					args: ["x", "serve", "-l", "tcp://127.0.0.1:{port}", "dist/public"],
					log: ".e2e/logs/app.log",
				},
			},
		},
	],
	agents,
} satisfies E2EConfig;
