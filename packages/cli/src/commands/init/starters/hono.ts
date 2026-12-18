import {
	BUN_TSCONFIG,
	json,
	NODE_DEV_DEPENDENCIES,
	NODE_TSCONFIG,
	TSX_DEV,
} from "./shared";
import type { FrameworkStarter } from "./types";

const HONO_BUN_ENTRY = `import { Hono } from "hono";

const app = new Hono();

app.get("/", (c) => c.text("Hello from Hono"));

export default app;
`;

const HONO_NODE_ENTRY = `import { serve } from "@hono/node-server";
import { Hono } from "hono";

const app = new Hono();

app.get("/", (c) => c.text("Hello from Hono"));

serve({ fetch: app.fetch, port: 3000 }, (info) => {
  console.log(\`Listening on http://localhost:\${info.port}\`);
});
`;

export const honoStarter: FrameworkStarter = ({ name, packageManager }) => {
	const bun = packageManager === "bun";
	return {
		files: [
			{
				path: "package.json",
				content: json({
					name,
					version: "0.0.0",
					private: true,
					type: "module",
					scripts: {
						dev: bun ? "bun --watch src/index.ts" : TSX_DEV,
						build: "tsc --noEmit",
					},
					dependencies: bun
						? { hono: "^5.0.3" }
						: { "@hono/node-server": "^2.1.13", hono: "^5.0.3" },
					devDependencies: bun
						? { "@types/bun": "^1.4.0", typescript: "^5.9.0" }
						: NODE_DEV_DEPENDENCIES,
				}),
			},
			{
				path: "tsconfig.json",
				content: json(bun ? BUN_TSCONFIG : NODE_TSCONFIG),
			},
			{
				path: "src/index.ts",
				content: bun ? HONO_BUN_ENTRY : HONO_NODE_ENTRY,
			},
		],
	};
};
