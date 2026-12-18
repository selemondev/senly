import { json } from "./shared";
import type { FrameworkStarter } from "./types";

const SOLID_START_TSCONFIG = {
	compilerOptions: {
		target: "ESNext",
		module: "ESNext",
		moduleResolution: "bundler",
		allowSyntheticDefaultImports: true,
		esModuleInterop: true,
		jsx: "preserve",
		jsxImportSource: "solid-js",
		allowJs: true,
		strict: true,
		noEmit: true,
		skipLibCheck: true,
		types: ["vite/client"],
		isolatedModules: true,
	},
};

export const solidStartStarter: FrameworkStarter = ({ name, appName }) => ({
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					dev: "vite",
					build: "vite build",
					start: "node .output/server/index.mjs",
				},
				dependencies: {
					"@solidjs/router": "^0.16.0",
					"@solidjs/start": "^2.2.5",
					"solid-js": "^1.9.15",
				},
				devDependencies: {
					nitro: "^3.0.261211-rc",
					typescript: "^5.9.0",
					vite: "^8.4.4",
				},
			}),
		},
		{
			path: "tsconfig.json",
			content: json(SOLID_START_TSCONFIG),
		},
		{
			path: "vite.config.ts",
			content: `import { solidStart } from "@solidjs/start/config";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [solidStart(), nitro()],
});
`,
		},
		{
			path: "src/app.tsx",
			content: `import { Router } from "@solidjs/router";
import { FileRoutes } from "@solidjs/start/router";
import { Suspense } from "solid-js";

export default function App() {
  return (
    <Router root={(props) => <Suspense>{props.children}</Suspense>}>
      <FileRoutes />
    </Router>
  );
}
`,
		},
		{
			path: "src/entry-client.tsx",
			content: `import { mount, StartClient } from "@solidjs/start/client";

mount(() => <StartClient />, document.getElementById("app")!);
`,
		},
		{
			path: "src/entry-server.tsx",
			content: `import { createHandler, StartServer } from "@solidjs/start/server";

export default createHandler(() => (
  <StartServer
    document={({ assets, children, scripts }) => (
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>${appName}</title>
          {assets}
        </head>
        <body>
          <div id="app">{children}</div>
          {scripts}
        </body>
      </html>
    )}
  />
));
`,
		},
		{
			path: "src/routes/index.tsx",
			content: `export default function Home() {
  return (
    <main>
      <h1>${appName}</h1>
    </main>
  );
}
`,
		},
	],
});
