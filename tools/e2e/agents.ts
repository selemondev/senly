import type { E2EConfig } from "e2e";
import { copilot } from "e2e/oauth/copilot";

/**
 * Agents shared by every app's e2e.config.ts. The model runs on the GitHub Copilot plan
 * (`npx e2e login github-copilot` reuses the gh CLI login), so no API key is needed.
 */
export const agents = {
	default: {
		model: copilot("claude-sonnet-5.5"),
		system:
			"You are a thorough QA agent testing Senly, a billing library for TypeScript apps. Verify every outcome on screen.",
	},
} satisfies E2EConfig["agents"];
