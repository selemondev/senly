import type { HeadConfig } from "vitepress";

export async function transformHead(): Promise<HeadConfig[]> {
	return [["link", { rel: "prefetch", href: "/logo-mark.svg", as: "image" }]];
}
