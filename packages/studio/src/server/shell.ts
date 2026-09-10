import type { HandshakeInfo } from "./handshake";

const BANNER_COLORS: Record<string, string> = {
	development: "#16a34a",
	test: "#d97706",
	production: "#dc2626",
};

/** Escape markup-bearing values before they land in the HTML shell. */
const escapeHtml = (value: string): string =>
	value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

/** Phase-1 shell: inert page proving the connection; the React app lands in Phase 2. */
export const renderShellPage = (
	handshake: HandshakeInfo,
): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Senly Studio — ${escapeHtml(handshake.appName)}</title>
<style>
	body { margin: 0; font-family: ui-sans-serif, system-ui, sans-serif; background: #0a0a0a; color: #fafafa; }
	.banner { padding: 10px 16px; font-weight: 600; letter-spacing: 0.02em; color: #fff; }
	main { padding: 24px 16px; max-width: 720px; margin: 0 auto; }
	h1 { font-size: 20px; margin: 0 0 8px; }
	pre { background: #171717; padding: 12px; border-radius: 8px; overflow: auto; }
</style>
</head>
<body>
<div class="banner" style="background:${BANNER_COLORS[handshake.environment] ?? "#525252"}">
	${handshake.environment.toUpperCase()}${handshake.readOnly ? " · READ-ONLY" : ""}
</div>
<main>
	<h1>Senly Studio</h1>
	<p>Connected to <strong>${escapeHtml(handshake.appName)}</strong>.</p>
	<pre>${escapeHtml(JSON.stringify(handshake, null, 2))}</pre>
</main>
</body>
</html>`;
