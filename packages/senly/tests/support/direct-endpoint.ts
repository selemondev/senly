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

export type DirectEndpoint = (input: DirectEndpointInput) => Promise<unknown>;
