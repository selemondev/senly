import type { E2EConfig } from "e2e";
import { copilot } from "e2e/oauth/copilot";

export const agents = {
	default: {
		model: copilot("claude-sonnet-5.5"),
		system:
			"You are a thorough QA agent testing Senly, a billing library for TypeScript apps. Verify every outcome on screen.",
	},
} satisfies E2EConfig["agents"];
