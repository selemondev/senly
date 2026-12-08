import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";

import { REDACTED_PLACEHOLDER } from "./secret-redactor";

const IGNORED_DIRECTORY_NAMES = new Set([
	".git",
	"node_modules",
	"dist",
	"build",
	".next",
	".turbo",
	".cache",
	"coverage",
]);

const IGNORED_FILE_NAMES = new Set([
	"bun.lock",
	"bun.lockb",
	"package-lock.json",
	"pnpm-lock.yaml",
	"yarn.lock",
]);

const BINARY_EXTENSIONS = new Set([
	".png",
	".jpg",
	".jpeg",
	".webp",
	".gif",
	".ico",
	".woff",
	".woff2",
	".ttf",
	".pdf",
	".zip",
	".gz",
	".tar",
	".wasm",
]);

const MAXIMUM_SCANNED_FILE_BYTES = 512 * 1024;

interface LeakDetectionRule {
	readonly ruleId: string;
	readonly description: string;
	readonly pattern: RegExp;
}

const LEAK_DETECTION_RULES: readonly LeakDetectionRule[] = [
	{
		ruleId: "senly_secret_assignment",
		description: "Hardcoded SENLY_SECRET literal",
		pattern: /\bSENLY_SECRET\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{16,}["']?/g,
	},
	{
		ruleId: "webhook_signing_secret",
		description: "Hardcoded webhook signing secret (whsec_*)",
		pattern: /\bwhsec_[A-Za-z0-9_-]{16,}\b/g,
	},
	{
		ruleId: "provider_secret_key",
		description: "Hardcoded live or test API secret key",
		pattern: /\b(?:sk_live|sk_test|rk_live|rk_test|re)_[A-Za-z0-9_-]{16,}\b/g,
	},
	{
		ruleId: "database_url_with_password",
		description: "Database or Redis connection string containing inline password",
		pattern:
			/\b(?:postgres(?:ql)?|mysql|rediss?):\/\/[^/\s:@]+:[^/\s@]{4,}@[^\s"'`]+/gi,
	},
	{
		ruleId: "private_key_block",
		description: "Embedded PEM private key block",
		pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g,
	},
];

export interface SecretLeakFinding {
	readonly filePath: string;
	readonly lineNumber: number;
	readonly ruleId: string;
	readonly description: string;
	readonly redactedPreview: string;
}

export interface SecretLeakScanReport {
	readonly scannedFileCount: number;
	readonly findings: readonly SecretLeakFinding[];
}

export interface ScanDirectoryOptions {
	readonly maxFiles?: number;
}

export const scanContentForSecretLeaks = (
	relativeFilePath: string,
	content: string,
): SecretLeakFinding[] => {
	const findings: SecretLeakFinding[] = [];
	const lines = content.split(/\r?\n/);

	for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
		const lineText = lines[lineIndex] ?? "";
		if (lineText.includes(REDACTED_PLACEHOLDER)) {
			continue;
		}
		for (const rule of LEAK_DETECTION_RULES) {
			rule.pattern.lastIndex = 0;
			const match = rule.pattern.exec(lineText);
			if (match !== null) {
				const redactedPreview = lineText
					.replace(rule.pattern, `[REDACTED:${rule.ruleId}]`)
					.trim()
					.slice(0, 140);
				findings.push({
					filePath: relativeFilePath,
					lineNumber: lineIndex + 1,
					ruleId: rule.ruleId,
					description: rule.description,
					redactedPreview,
				});
			}
		}
	}

	return findings;
};

export const scanDirectoryForSecretLeaks = async (
	rootDirectory: string,
	options: ScanDirectoryOptions = {},
): Promise<SecretLeakScanReport> => {
	const maxFiles = options.maxFiles ?? 1000;
	const findings: SecretLeakFinding[] = [];
	let scannedFileCount = 0;

	const walkDirectory = async (currentDirectory: string): Promise<void> => {
		if (scannedFileCount >= maxFiles) {
			return;
		}
		const directoryEntries = await readdir(currentDirectory, {
			withFileTypes: true,
		});
		for (const entry of directoryEntries) {
			if (scannedFileCount >= maxFiles) {
				return;
			}
			const fullPath = join(currentDirectory, entry.name);
			if (entry.isDirectory()) {
				if (IGNORED_DIRECTORY_NAMES.has(entry.name)) {
					continue;
				}
				await walkDirectory(fullPath);
				continue;
			}
			if (!entry.isFile()) {
				continue;
			}
			if (
				IGNORED_FILE_NAMES.has(entry.name) ||
				BINARY_EXTENSIONS.has(extname(entry.name).toLowerCase())
			) {
				continue;
			}
			const fileStats = await stat(fullPath);
			if (fileStats.size > MAXIMUM_SCANNED_FILE_BYTES) {
				continue;
			}
			const fileContent = await readFile(fullPath, "utf8");
			scannedFileCount += 1;
			const relativeFilePath = relative(rootDirectory, fullPath);
			findings.push(...scanContentForSecretLeaks(relativeFilePath, fileContent));
		}
	};

	await walkDirectory(rootDirectory);

	return {
		scannedFileCount,
		findings,
	};
};
