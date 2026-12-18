import {
	BUN_TSCONFIG,
	json,
	NODE_DEV_DEPENDENCIES,
	NODE_TSCONFIG,
	TSX_DEV,
} from "./shared";
import type { FrameworkStarter } from "./types";

const ELYSIA_BUN_ENTRY = `import { Elysia } from "elysia";

new Elysia()
  .get("/", () => "Hello from Elysia")
  .listen(3000);
`;

const ELYSIA_NODE_ENTRY = `import { node } from "@elysiajs/node";
import { Elysia } from "elysia";

new Elysia({ adapter: node() })
  .use(new Elysia().get("/", () => "Hello from Elysia"))
  .listen(3000);
`;

export const elysiaStarter: FrameworkStarter = ({ name, packageManager }) => {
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
						? { elysia: "^1.4.32" }
						: { "@elysiajs/node": "^1.4.5", elysia: "^1.4.32" },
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
				content: bun ? ELYSIA_BUN_ENTRY : ELYSIA_NODE_ENTRY,
			},
		],
	};
};
