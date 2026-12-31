import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";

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
		pattern: /\bwhsec_[A-Za-z0-9_-]{16,}/g,
	},
	{
		ruleId: "webhook_secret_header",
		description: "Hardcoded webhook secret header",
		pattern:
			/\bverif-hash["']?\s*[=:]\s*(?:"(?:[^"\\]|\\.)+"|'(?:[^'\\]|\\.)+')/gi,
	},
	{
		ruleId: "provider_secret_key",
		description: "Hardcoded live or test API secret key",
		pattern:
			/\b(?:sk_live|sk_test|sk_sandbox|rk_live|rk_test)_[A-Za-z0-9_-]{16,}|FLWSECK(?:_TEST)?(?:-[\w-]+|[a-zA-Z0-9]{12,})/g,
	},
	{
		ruleId: "resend_api_key",
		description: "Hardcoded Resend API key",
		pattern:
			/\bre_(?=[A-Za-z0-9_]*\d)(?=[A-Za-z0-9_]*[A-Z])[A-Za-z0-9_]{20,}\b/g,
	},
	{
		ruleId: "database_url_with_password",
		description:
			"Database or Redis connection string containing inline password",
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
	/** Local env files skipped on purpose: they are where secrets belong. */
	readonly skippedEnvFiles: readonly string[];
	/** Paths that could not be read; the scan went on without them. */
	readonly unreadablePaths: readonly string[];
}

/**
 * `.env`, `.env.local`, `.env.production` and the like hold real secrets by
 * design and stay out of git. Templates such as `.env.example` are shared,
 * so they are scanned.
 */
const ENV_TEMPLATE_SUFFIXES = new Set([
	"example",
	"sample",
	"template",
	"schema",
	"dist",
	"defaults",
]);

export const isLocalEnvFile = (fileName: string): boolean => {
	if (fileName !== ".env" && !fileName.startsWith(".env.")) {
		return false;
	}
	const suffixes = fileName.split(".").slice(2);
	return !suffixes.some((suffix) =>
		ENV_TEMPLATE_SUFFIXES.has(suffix.toLowerCase()),
	);
};

const redactLine = (lineText: string): string => {
	let redacted = lineText;
	for (const rule of LEAK_DETECTION_RULES) {
		rule.pattern.lastIndex = 0;
		redacted = redacted.replace(rule.pattern, `[REDACTED:${rule.ruleId}]`);
	}
	return redacted;
};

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
		const redactedPreview = redactLine(lineText).trim().slice(0, 140);
		for (const rule of LEAK_DETECTION_RULES) {
			rule.pattern.lastIndex = 0;
			const match = rule.pattern.exec(lineText);
			if (match !== null) {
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
	const skippedEnvFiles: string[] = [];
	const unreadablePaths: string[] = [];
	let scannedFileCount = 0;

	const walkDirectory = async (currentDirectory: string): Promise<void> => {
		if (scannedFileCount >= maxFiles) {
			return;
		}
		let directoryEntries: Dirent[];
		try {
			directoryEntries = await readdir(currentDirectory, {
				withFileTypes: true,
			});
		} catch {
			unreadablePaths.push(relative(rootDirectory, currentDirectory) || ".");
			return;
		}
		for (const entry of directoryEntries) {
			if (scannedFileCount >= maxFiles) {
				return;
			}
			const fullPath = join(currentDirectory, entry.name);
			const relativeFilePath = relative(rootDirectory, fullPath);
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
			if (isLocalEnvFile(entry.name)) {
				skippedEnvFiles.push(relativeFilePath);
				continue;
			}
			if (
				IGNORED_FILE_NAMES.has(entry.name) ||
				BINARY_EXTENSIONS.has(extname(entry.name).toLowerCase())
			) {
				continue;
			}
			let fileContent: string;
			try {
				const fileStats = await stat(fullPath);
				if (fileStats.size > MAXIMUM_SCANNED_FILE_BYTES) {
					continue;
				}
				fileContent = await readFile(fullPath, "utf8");
			} catch {
				unreadablePaths.push(relativeFilePath);
				continue;
			}
			scannedFileCount += 1;
			findings.push(
				...scanContentForSecretLeaks(relativeFilePath, fileContent),
			);
		}
	};

	await walkDirectory(rootDirectory);

	return {
		scannedFileCount,
		findings,
		skippedEnvFiles,
		unreadablePaths,
	};
};
