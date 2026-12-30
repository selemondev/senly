import type { AppContext, PressPlugin } from "fumapress";
import { llmsPlugin } from "fumapress/plugins/llms.txt";

import { docsVersion } from "./versions";

export function versionMarkdown<C extends AppContext["$context"]>(
	versions: string[],
): PressPlugin<C> {
	async function getLLMText(this: AppContext<C>, page: C["page"]) {
		for (const adapter of this.adapters) {
			const text = await adapter["core:get-text"]?.call(this, page);
			if (text !== undefined) {
				return `# ${page.data.title} (${page.url})\n\n${text}`;
			}
		}
	}

	const markdown = llmsPlugin<C>({ getLLMText });
	return {
		...markdown,
		async createPages(routes) {
			await markdown.createPages?.call(this, {
				...routes,
				createApiIsomorphic(route) {
					if (route.path !== "/llms.txt" && route.path !== "/llms-full.txt") {
						routes.createApiIsomorphic(route);
					}
				},
			});
			for (const version of versions) {
				const base = `/docs/${version}`;
				const pages = async () =>
					(await this.getLoader())
						.getPages()
						.filter((page) => docsVersion(page.url) === version);
				const index = async () => {
					const links = (await pages()).map(({ data, url }) => {
						const title = (data.title ?? url).replaceAll(/[[\]]/g, "\\$&");
						const summary = data.description ? `: ${data.description}` : "";
						return `- [${title}](${url}.md)${summary}`;
					});
					return new Response(
						`# ${this.siteConfig.name} ${version}\n\n${links.join("\n")}`,
					);
				};
				const full = async () => {
					const text = await Promise.all(
						(await pages()).map((page) => getLLMText.call(this, page)),
					);
					return new Response(
						text.filter((item) => item !== undefined).join("\n\n"),
					);
				};
				for (const path of version === versions[0] ? ["", base] : [base]) {
					routes.createApiIsomorphic({
						path: `${path}/llms.txt`,
						handler: index,
					});
					routes.createApiIsomorphic({
						path: `${path}/llms-full.txt`,
						handler: full,
					});
				}
			}
		},
	};
}
