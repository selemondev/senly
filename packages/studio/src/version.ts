import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageJson: unknown = JSON.parse(
	readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), "../package.json"),
		"utf8",
	),
);

// SAFETY: package.json is repo-authored JSON, and a missing version falls back to "0.0.0".
const { version } = packageJson as { version?: string };

export const CONNECTOR_VERSION = version ?? "0.0.0";
