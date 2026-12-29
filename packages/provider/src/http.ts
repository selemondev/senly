export async function discardResponse(response: Response) {
	if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
}
