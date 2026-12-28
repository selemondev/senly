export const MAX_INBOUND_BODY_BYTES = 65_536;

export async function readCallbackBody(
	request: Request,
	tooLarge: (size: number) => Error,
): Promise<Uint8Array> {
	const declared = Number(request.headers.get("content-length"));
	if (declared > MAX_INBOUND_BODY_BYTES) throw tooLarge(declared);
	if (!request.body) return new Uint8Array();
	const chunks = [];
	let length = 0;
	for await (const bytes of request.body) {
		length += bytes.byteLength;
		if (length > MAX_INBOUND_BODY_BYTES) throw tooLarge(length);
		chunks.push(bytes);
	}
	if (chunks.length === 1) return chunks[0]!;
	const body = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return body;
}
