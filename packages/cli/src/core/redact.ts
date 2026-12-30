import { stripVTControlCharacters } from "node:util";

import { providerSecrets } from "./provider-environment";

// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

const providerSetting = String.raw`\b(?:${Array.from(providerSecrets, RegExp.escape).join("|")}|verif-hash)["']?\s*[=:]`;
const providerCredentials = new RegExp(
	String.raw`(${providerSetting}\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\r\n]*?(?=${providerSetting}|[\r\n]|$))`,
	"gi",
);

const PATTERNS: [RegExp, string][] = [
	[providerCredentials, "$1…"],
	[
		/(SENLY_(?:TUNNEL_CLOUDFLARE_(?:TOKEN|RELAY_KEY)|CLOUDFLARE_STUDIO_RELAY_KEY)["']?\s*[=:]\s*["']?)[^\s"',;}]*/gi,
		"$1…",
	],
	[/\b([sr]k_(?:test|live|sandbox)_)[a-z0-9_=-]+/gi, "$1…"],
	[/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*):[^\s@/]*@/gi, "$1@"],
	[/\bwhsec_[A-Za-z0-9+/=_-]+/g, "whsec_…"],
	[/\b(Bearer|Basic)\s+[A-Za-z0-9+/=._~-]{8,}/gi, "$1 …"],
	[/(FLWSECK(?:_TEST)?)(?:(-)[\w-]+|[a-zA-Z0-9]{12,})/g, "$1$2…"],
	[
		/\b((?:DARAJA|MPESA)_[A-Z_]*|consumer[_ -]?(?:key|secret)|pass[_ -]?key|initiator[_ -]?password|payer[_ -]?(?:identifier|address)|recipient[_ -]?identifier)(["']?\s*[=:]\s*)["']?[^\s"',;}\]]+["']?/gi,
		"$1$2…",
	],
];

export const redact = (text: string): string =>
	PATTERNS.reduce(
		(current, [pattern, replacement]) => current.replace(pattern, replacement),
		text,
	);

export const plain = (text: string): string =>
	redact(stripVTControlCharacters(text)).replace(CONTROL, "");

export const urlWithoutPassword = (raw: string): string => {
	try {
		const url = new URL(raw);
		url.password = "";
		return url.toString();
	} catch {
		return plain(raw);
	}
};
