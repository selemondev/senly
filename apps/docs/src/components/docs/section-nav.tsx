"use client";

import { usePathname } from "fumadocs-core/framework";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "fumadocs-ui/components/ui/popover";
import { Check, ChevronsUpDown } from "lucide-react";
import { useState } from "react";

export interface DocsSection {
	title: string;
	description: string;
	url: string;
	urls: readonly string[];
}

export function SectionNav({ sections }: { sections: readonly DocsSection[] }) {
	const pathname = usePathname();
	const [open, setOpen] = useState(false);
	const current =
		sections.find((section) => section.urls.includes(pathname)) ?? sections[0];
	if (current === undefined) return null;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger data-section-trigger="">
				<span data-section-text="">
					<span data-section-title="">{current.title}</span>
					<span data-section-description="">{current.description}</span>
				</span>
				<ChevronsUpDown aria-hidden="true" />
			</PopoverTrigger>
			<PopoverContent align="start" sideOffset={6} data-section-menu="">
				<nav aria-label="Documentation sections">
					<ul>
						{sections.map((section) => {
							const active = section === current;
							return (
								<li key={section.url}>
									<a
										href={section.url}
										data-active={active}
										aria-current={active ? "page" : undefined}
										onClick={() => setOpen(false)}
									>
										<span data-section-text="">
											<span data-section-title="">{section.title}</span>
											<span data-section-description="">
												{section.description}
											</span>
										</span>
										{active ? <Check aria-hidden="true" /> : null}
									</a>
								</li>
							);
						})}
					</ul>
				</nav>
			</PopoverContent>
		</Popover>
	);
}
