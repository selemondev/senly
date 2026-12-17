export type DirectEndpointInput = {
	method?: string;
	body?: unknown;
	params?: unknown;
	query?: unknown;
	headers?: unknown;
	request?: unknown;
	context?: unknown;
	asResponse?: boolean;
	returnHeaders?: boolean;
	returnStatus?: boolean;
};

// STRUCTURAL: type-erased direct-call signature for any endpoint whose response shape varies by route and call mode.
export type DirectEndpoint = (input: DirectEndpointInput) => Promise<unknown>;
