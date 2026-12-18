import { json } from "./shared";
import type { FrameworkStarter } from "./types";

const NEXT_TSCONFIG = {
	compilerOptions: {
		target: "ES2022",
		lib: ["dom", "dom.iterable", "esnext"],
		allowJs: true,
		skipLibCheck: true,
		strict: true,
		noEmit: true,
		esModuleInterop: true,
		module: "esnext",
		moduleResolution: "bundler",
		resolveJsonModule: true,
		isolatedModules: true,
		jsx: "react-jsx",
		incremental: true,
		plugins: [{ name: "next" }],
	},
	include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
	exclude: ["node_modules"],
};

export const nextStarter: FrameworkStarter = ({ name, appName }) => ({
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					dev: "next dev",
					build: "next build",
					start: "next start",
				},
				dependencies: {
					next: "^16.5.3",
					react: "^19.3.1",
					"react-dom": "^19.3.1",
				},
				devDependencies: {
					"@types/node": "^26.0.0",
					"@types/react": "^19.3.0",
					"@types/react-dom": "^19.3.0",
					typescript: "^5.9.0",
				},
			}),
		},
		{
			path: "tsconfig.json",
			content: json(NEXT_TSCONFIG),
		},
		{
			path: "next.config.ts",
			content: `import type { NextConfig } from "next";

const nextConfig: NextConfig = {};

export default nextConfig;
`,
		},
		{
			path: "app/layout.tsx",
			content: `import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: ${JSON.stringify(appName)},
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`,
		},
		{
			path: "app/page.tsx",
			content: `export default function HomePage() {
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
