const DATE_PREFIX = /^\/docs\/(\d{4}-\d{2}-\d{2})(?=\/|[?#]|$)/;
export const VERSION_KEY = "senly:docs:version";

export function docsVersion(url: string) {
	return DATE_PREFIX.exec(url)?.[1];
}

export function topicPath(url: string) {
	return url.replace(DATE_PREFIX, "/docs");
}

export function versionPath(url: string, version: string) {
	return topicPath(url).replace(/^\/docs(?=\/|[?#]|$)/, `/docs/${version}`);
}

export interface VersionLink {
	version: string;
	href: string;
	available: boolean;
}

export function versionLinks(
	url: string,
	versions: string[],
	exists: (url: string) => boolean,
): VersionLink[] {
	return versions.map((version) => {
		const target = versionPath(url, version);
		const available = exists(target);
		return {
			version,
			available,
			href: available ? target : `/docs/${version}?unavailable=1`,
		};
	});
}
