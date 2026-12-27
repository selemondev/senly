const command =
	/^(?:[A-Z_]+=\S+ )*(?:npx|npm|pnpm|yarn|bunx?|senly(?:-mcp)?|openssl|dotenvx|infisical|docker|git|tsc|curl|redis-cli|kubectl|cloudflared|node)\s+\S/;
const subcommand =
	/^(?:init|migrate|doctor|rehash|upgrade|listen|trigger|generate|clocks|paybill|providers|agents|help|telemetry|dev|studio|mcp|ai)(?:\s+\S|$)/;

export function isInlineCommand(text: string, cliPage = false) {
	if (command.test(text)) return true;
	if (cliPage || text.includes(" ")) return subcommand.test(text);
	return /^(?:init|migrate|doctor|rehash|listen|upgrade|generate)$/.test(text);
}

export const senlyCommandInText = /\bsenly [a-z]+(?: --[\w-]+)*\b/;
