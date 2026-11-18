export const PUBLIC_NO_STORE_PREFIXES = [
	"/checkout/sessions/public/",
	"/pay/",
	"/payment_links/public/",
] as const;

export const isPublicNoStorePath = (path: string): boolean =>
	PUBLIC_NO_STORE_PREFIXES.some((prefix) => path.startsWith(prefix));

const routePath = (request: Request, basePath: string): string => {
	const pathname = new URL(request.url).pathname;
	const base = basePath === "/" ? "" : basePath.replace(/\/+$/, "");
	return base && pathname.startsWith(`${base}/`)
		? pathname.slice(base.length)
		: pathname;
};

export const withPublicNoStore = (
	response: Response,
	request: Request,
	basePath: string,
): Response => {
	if (!isPublicNoStorePath(routePath(request, basePath))) return response;
	if (response.headers.get("Cache-Control")?.includes("no-store")) {
		return response;
	}
	const marked = new Response(response.body, response);
	marked.headers.set("Cache-Control", "no-store");
	return marked;
};
