const DARAJA_TOKEN_PATH = "/oauth/v1/generate";

type Fetch = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

const urlOf = (input: string | URL | Request) =>
	String(input instanceof Request ? input.url : input);

export const answerSafaricom =
	(realFetch: Fetch): Fetch =>
	async (input, init) => {
		const url = urlOf(input);
		if (!url.includes("safaricom.co.ke")) return realFetch(input, init);
		if (url.includes(DARAJA_TOKEN_PATH)) {
			return Response.json({
				access_token: "test-access-token",
				expires_in: "3599",
			});
		}
		return new Response("{}", { status: 500 });
	};

export const callsSafaricomApi = (input: string | URL | Request) => {
	const url = urlOf(input);
	return url.includes("safaricom.co.ke") && !url.includes(DARAJA_TOKEN_PATH);
};
