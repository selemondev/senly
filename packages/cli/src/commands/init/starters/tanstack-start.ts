import { json } from "./shared";
import type { FrameworkStarter } from "./types";

const TANSTACK_START_TSCONFIG = {
	include: ["**/*.ts", "**/*.tsx"],
	compilerOptions: {
		target: "ES2022",
		jsx: "react-jsx",
		module: "ESNext",
		lib: ["ES2022", "DOM", "DOM.Iterable"],
		types: ["vite/client", "node"],
		moduleResolution: "bundler",
		allowImportingTsExtensions: true,
		verbatimModuleSyntax: false,
		noEmit: true,
		skipLibCheck: true,
		strict: true,
	},
};

export const tanstackStartStarter: FrameworkStarter = ({ name, appName }) => ({
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					dev: "vite dev --port 3000",
					build: "vite build",
					preview: "vite preview",
				},
				dependencies: {
					"@tanstack/react-router": "^1.171.0",
					"@tanstack/react-start": "^1.170.1",
					react: "^19.3.1",
					"react-dom": "^19.3.1",
				},
				devDependencies: {
					"@types/node": "^26.0.0",
					"@types/react": "^19.3.0",
					"@types/react-dom": "^19.3.0",
					"@vitejs/plugin-react": "^6.3.1",
					typescript: "^5.9.0",
					vite: "^8.4.4",
				},
			}),
		},
		{
			path: "tsconfig.json",
			content: json(TANSTACK_START_TSCONFIG),
		},
		{
			path: "vite.config.ts",
			content: `import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  server: { port: 3000 },
  plugins: [tanstackStart(), viteReact()],
});
`,
		},
		{
			path: "src/router.tsx",
			content: `import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
`,
		},
		{
			path: "src/routes/__root.tsx",
			content: `import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: ${JSON.stringify(appName)} },
    ],
  }),
  component: RootComponent,
});

function RootComponent() {
  return (
    <RootDocument>
      <Outlet />
    </RootDocument>
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
`,
		},
		{
			path: "src/routes/index.tsx",
			content: `import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: HomePage,
});

function HomePage() {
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
