import { storedPhone } from "@/core/payments/stored-phone";
import { deriveInstanceKey } from "@/core/security/instance-key";

import {
	consumePromptAllowance,
	type PromptLimitContext,
} from "./prompt-limit";

export {
	resolvePromptLimits,
	PROMPT_LIMITS,
	PROMPT_LIMIT_CEILINGS,
	PAYMENT_PROMPT_LIMIT_EXCEEDED,
} from "./prompt-limit";

export function consumePhonePromptAllowance(
	context: PromptLimitContext,
	input: Parameters<typeof consumePromptAllowance>[1],
) {
	return consumePromptAllowance(
		context,
		{
			...input,
			phoneNumber: storedPhone(input.phoneNumber) ?? input.phoneNumber,
		},
		{
			key: deriveInstanceKey(context.secret, "stk-prompt-limit"),
			prefix: "stk_prompts",
		},
	);
}
