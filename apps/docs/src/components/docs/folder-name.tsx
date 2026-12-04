"use client";

import { usePathname, useRouter } from "fumadocs-core/framework";
import { type ReactNode, useEffect, useRef } from "react";

export function FolderName({
	name,
	url,
	urls,
}: {
	name: ReactNode;
	url: string;
	urls: readonly string[];
}) {
	const ref = useRef<HTMLSpanElement>(null);
	const pathname = usePathname();
	const router = useRouter();

	useEffect(() => {
		const trigger = ref.current?.closest("button");
		if (!trigger) return;
		const open = () => {
			if (!urls.includes(pathname)) router.push(url);
		};
		trigger.addEventListener("click", open);
		return () => trigger.removeEventListener("click", open);
	}, [pathname, router, url, urls]);

	return <span ref={ref}>{name}</span>;
}
