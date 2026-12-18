import { json, NODE_DEV_DEPENDENCIES, NODE_TSCONFIG, TSX_DEV } from "./shared";
import type { FrameworkStarter } from "./types";

const EXPRESS_ENTRY = `import express from "express";

const app = express();

app.use(express.json());

app.get("/", (_request, response) => {
  response.send("Hello from express");
});

app.listen(3000, () => {
  console.log("Listening on http://localhost:3000");
});
`;

export const expressStarter: FrameworkStarter = ({ name }) => ({
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					dev: TSX_DEV,
					build: "tsc --noEmit",
				},
				dependencies: {
					express: "^5.3.0",
				},
				devDependencies: {
					"@types/express": "^5.0.0",
					...NODE_DEV_DEPENDENCIES,
				},
			}),
		},
		{
			path: "tsconfig.json",
			content: json(NODE_TSCONFIG),
		},
		{
			path: "src/index.ts",
			content: EXPRESS_ENTRY,
		},
	],
});
