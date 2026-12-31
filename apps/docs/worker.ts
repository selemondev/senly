import {
	exampleFor,
	examplePath,
	exampleRoutes,
} from "./src/lib/regional-examples";

type Env = { ASSETS: { fetch(request: Request): Promise<Response> } };
type VisitorRequest = Request & { cf?: { country?: string | null } };

const routes = exampleRoutes();

export default {
	async fetch(request: VisitorRequest, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname.startsWith("/_examples/"))
			return new Response(null, { status: 404 });
		if (!["GET", "HEAD"].includes(request.method))
			return env.ASSETS.fetch(request);

		const accept = request.headers.get("Accept") ?? "";
		const markdown = accept
			.split(",")
			.some((value) => value.trim().toLowerCase() === "text/markdown");
		const path =
			markdown && routes.has(url.pathname + ".md")
				? url.pathname + ".md"
				: url.pathname;
		const route = routes.get(path);
		if (!route) return env.ASSETS.fetch(request);

		const { currency } = exampleFor(request.cf?.country);
		url.pathname = examplePath(currency, path);
		const asset = await env.ASSETS.fetch(new Request(url, request));
		const headers = new Headers(asset.headers);
		headers.set("Cache-Control", "private, no-store");
		headers.append("Vary", "Accept");
		if (asset.ok) {
			headers.set("Content-Type", route.type + "; charset=utf-8");
			if (route.type !== "text/html") headers.set("X-Robots-Tag", "noindex");
		}
		return new Response(asset.body, { status: asset.status, headers });
	},
};
