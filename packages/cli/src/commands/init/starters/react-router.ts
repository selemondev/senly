import { json } from "./shared";
import type { FrameworkStarter } from "./types";

const REACT_ROUTER_TSCONFIG = {
	include: [
		"**/*",
		"**/.server/**/*",
		"**/.client/**/*",
		".react-router/types/**/*",
	],
	compilerOptions: {
		lib: ["DOM", "DOM.Iterable", "ES2022"],
		types: ["node", "vite/client"],
		target: "ES2022",
		module: "ES2022",
		moduleResolution: "bundler",
		jsx: "react-jsx",
		rootDirs: [".", "./.react-router/types"],
		esModuleInterop: true,
		verbatimModuleSyntax: true,
		noEmit: true,
		resolveJsonModule: true,
		skipLibCheck: true,
		strict: true,
	},
};

export const reactRouterStarter: FrameworkStarter = ({ name, appName }) => ({
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					build: "react-router build",
					dev: "react-router dev",
					start: "react-router-serve ./build/server/index.js",
					typecheck: "react-router typegen && tsc",
				},
				dependencies: {
					"@react-router/node": "^8.5.5",
					"@react-router/serve": "^8.5.5",
					isbot: "^5.2.6",
					react: "^19.3.1",
					"react-dom": "^19.3.1",
					"react-router": "^8.5.5",
				},
				devDependencies: {
					"@react-router/dev": "^8.5.5",
					"@types/node": "^26.0.0",
					"@types/react": "^19.3.0",
					"@types/react-dom": "^19.3.0",
					typescript: "^5.9.0",
					vite: "^8.4.4",
				},
			}),
		},
		{
			path: "tsconfig.json",
			content: json(REACT_ROUTER_TSCONFIG),
		},
		{
			path: "react-router.config.ts",
			content: `import type { Config } from "@react-router/dev/config";

export default {
  ssr: true,
} satisfies Config;
`,
		},
		{
			path: "vite.config.ts",
			content: `import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [reactRouter()],
});
`,
		},
		{
			path: "app/root.tsx",
			content: `import type { ReactNode } from "react";
import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}
`,
		},
		{
			path: "app/routes.ts",
			content: `import { type RouteConfig, index } from "@react-router/dev/routes";

export default [index("routes/home.tsx")] satisfies RouteConfig;
`,
		},
		{
			path: "app/routes/home.tsx",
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
