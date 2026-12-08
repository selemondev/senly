import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

import { createSandbox, type Sandbox, type SandboxOptions } from "./sandbox";

export const DEFAULT_PORT = 8989;

export interface ServeOptions extends SandboxOptions {
	/** Port to listen on; 0 picks a free one. Default 8989. */
	port?: number;
	/** Interface to bind. Default 127.0.0.1. */
	host?: string;
}

export interface SandboxServer {
	url: string;
	port: number;
	sandbox: Sandbox;
	close(): Promise<void>;
}

const readBody = async (
	incoming: IncomingMessage,
): Promise<Uint8Array<ArrayBuffer>> => {
	const chunks: Uint8Array[] = [];
	let length = 0;
	for await (const chunk of incoming) {
		const bytes: Uint8Array = chunk;
		chunks.push(bytes);
		length += bytes.byteLength;
	}
	const body = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return body;
};

const toRequest = async (
	incoming: IncomingMessage,
	origin: string,
): Promise<Request> => {
	const headers = new Headers();
	for (const [name, value] of Object.entries(incoming.headers)) {
		for (const entry of [value ?? []].flat()) headers.append(name, entry);
	}
	const method = incoming.method ?? "GET";
	const hasBody = method !== "GET" && method !== "HEAD";
	return new Request(new URL(incoming.url ?? "/", origin), {
		method,
		headers,
		body: hasBody ? await readBody(incoming) : null,
	});
};

const writeResponse = async (response: Response, outgoing: ServerResponse) => {
	const body = new Uint8Array(await response.arrayBuffer());
	outgoing.writeHead(response.status, Object.fromEntries(response.headers));
	outgoing.end(body);
};

export const serve = async (
	options: ServeOptions = {},
): Promise<SandboxServer> => {
	const {
		port = DEFAULT_PORT,
		host = "127.0.0.1",
		...sandboxOptions
	} = options;
	const sandbox = createSandbox(sandboxOptions);
	const urlHost = host.includes(":") ? `[${host}]` : host;
	let origin = `http://${urlHost}:${port}`;
	const server = createServer((incoming, outgoing) => {
		toRequest(incoming, origin)
			.then((request) => sandbox.fetch(request))
			.then((response) => writeResponse(response, outgoing))
			.catch((cause: Error) => {
				outgoing.writeHead(500, { "content-type": "text/plain" });
				outgoing.end(cause.message);
			});
	});
	const listening = Promise.withResolvers<void>();
	server.once("error", listening.reject);
	server.listen(port, host, () => listening.resolve());
	await listening.promise;
	// SAFETY: a TCP server listening on a port reports an AddressInfo, never a pipe path.
	const bound = (server.address() as AddressInfo).port;
	origin = `http://${urlHost}:${bound}`;
	return {
		url: origin,
		port: bound,
		sandbox,
		close: () => {
			sandbox.close();
			const closed = Promise.withResolvers<void>();
			server.close((error) =>
				error ? closed.reject(error) : closed.resolve(),
			);
			server.closeAllConnections();
			return closed.promise;
		},
	};
};
