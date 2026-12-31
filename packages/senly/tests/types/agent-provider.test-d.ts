import type { AgentAuthorizationPolicyCreateRequest } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";

declare const db: InternalAdapter;
declare const request: AgentAuthorizationPolicyCreateRequest;

// @ts-expect-error Only the API can resolve omitted providers from the active configuration.
void db.createAgentAuthorizationPolicy(request);
void db.createAgentAuthorizationPolicy({
	...request,
	allowed_providers: ["wallet"],
});
