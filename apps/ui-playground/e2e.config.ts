import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

import { agents } from "../../tools/e2e/agents";

// Tests run against the production build (`bun run build` first) served by `vite preview`.
export default {
	targets: [
		{
			name: "ui-playground",
			engine: web({ viewport: { width: 1440, height: 900 } }),
			app: {
				url: "http://127.0.0.1:0",
				command: {
					executable: "bun",
					args: [
						"x",
						"vite",
						"preview",
						"--host",
						"127.0.0.1",
						"--port",
						"{port}",
						"--strictPort",
					],
					log: ".e2e/logs/app.log",
				},
			},
		},
	],
	agents,
} satisfies E2EConfig;
