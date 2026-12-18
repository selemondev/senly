import { json } from "./shared";
import type { FrameworkStarter } from "./types";

const WAKU_TSCONFIG = {
	compilerOptions: {
		target: "ESNext",
		module: "ESNext",
		moduleResolution: "bundler",
		jsx: "react-jsx",
		strict: true,
		skipLibCheck: true,
		noEmit: true,
		esModuleInterop: true,
	},
	include: ["src", "waku.config.ts"],
};

export const wakuStarter: FrameworkStarter = ({ name, appName }) => ({
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					dev: "waku dev",
					build: "waku build",
					start: "waku start",
				},
				dependencies: {
					react: "^19.3.1",
					"react-dom": "^19.3.1",
					waku: "^1.0.0-rc.7",
				},
				devDependencies: {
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
			content: json(WAKU_TSCONFIG),
		},
		{
			path: "waku.config.ts",
			content: `import { defineConfig } from "waku/config";

export default defineConfig({});
`,
		},
		{
			path: "src/pages/_layout.tsx",
			content: `import type { ReactNode } from "react";

export default async function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${appName}</title>
      </head>
      <body>{children}</body>
    </html>
  );
}

export const getConfig = async () => ({ render: "static" }) as const;
`,
		},
		{
			path: "src/pages/index.tsx",
			content: `export default async function HomePage() {
  return (
    <main>
      <h1>${appName}</h1>
    </main>
  );
}

export const getConfig = async () => ({ render: "static" }) as const;
`,
		},
	],
});
