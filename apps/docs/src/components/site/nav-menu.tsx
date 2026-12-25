"use client";

import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@senly/ui/react/accordion";
import {
	NavigationMenu,
	NavigationMenuContent,
	NavigationMenuItem,
	NavigationMenuLink,
	NavigationMenuList,
	NavigationMenuTrigger,
} from "@senly/ui/react/navigation-menu";

import { NAV_MENUS, type NavMenuData } from "./nav-data";

function closeMobileMenu() {
	const toggle = document.querySelector<HTMLButtonElement>(
		'#nd-nav button[data-panel-open][aria-expanded="true"]',
	);
	toggle?.click();
	toggle?.focus({ preventScroll: true });
}

function MenuGroups({
	menu,
	mobile = false,
}: {
	menu: NavMenuData;
	mobile?: boolean;
}) {
	const Link = mobile ? "a" : NavigationMenuLink;

	return (
		<div className="grid gap-4 sm:grid-cols-2 sm:gap-0 sm:divide-x sm:divide-fd-border">
			{menu.groups.map((group) => (
				<div key={group.title} className="sm:first:pe-2 sm:last:ps-2">
					<p className="px-3 pt-1 pb-1.5 font-mono text-xs text-fd-muted-foreground">
						{group.title}
					</p>
					<ul aria-label={group.title}>
						{group.links.map(({ icon: Icon, text, description, url }) => (
							<li key={url}>
								<Link
									href={url}
									onClick={mobile ? closeMobileMenu : undefined}
									className="group flex rounded-lg hover:bg-fd-accent focus-visible:bg-fd-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
								>
									<span className="flex items-center gap-3 max-sm:px-2 max-sm:py-2">
										<span className="grid size-8 shrink-0 place-items-center rounded-lg border border-fd-border bg-fd-card text-fd-foreground shadow-xs transition-colors group-hover:text-brand-deep group-focus-visible:text-brand-deep">
											<Icon aria-hidden="true" className="size-4" />
										</span>
										<span className="flex flex-col">
											<strong className="text-sm font-medium text-fd-foreground">
												{text}
											</strong>
											<span className="text-[13px] leading-snug text-fd-muted-foreground">
												{description}
											</span>
										</span>
									</span>
								</Link>
							</li>
						))}
					</ul>
				</div>
			))}
		</div>
	);
}

export function NavMenu() {
	return (
		<li>
			<NavigationMenu closeDelay={120}>
				<NavigationMenuList>
					{NAV_MENUS.map((menu) => (
						<NavigationMenuItem
							key={menu.id}
							value={menu.id}
							className={
								menu.id === "use-cases" || menu.id === "integrations"
									? "max-md:hidden"
									: undefined
							}
						>
							{"url" in menu ? (
								<NavigationMenuLink
									className="site-nav-item whitespace-nowrap"
									href={menu.url}
								>
									{menu.text}
								</NavigationMenuLink>
							) : (
								<>
									<NavigationMenuTrigger className="site-nav-item">
										{menu.text}
									</NavigationMenuTrigger>
									<NavigationMenuContent>
										<div className="max-h-[calc(100dvh-6rem)] w-[min(39rem,calc(100vw-4rem))] overflow-y-auto overscroll-contain [scrollbar-width:thin]">
											<MenuGroups menu={menu} />
										</div>
									</NavigationMenuContent>
								</>
							)}
						</NavigationMenuItem>
					))}
				</NavigationMenuList>
			</NavigationMenu>
		</li>
	);
}

export function MobileNavMenu() {
	return (
		<Accordion
			onKeyDown={(event) => {
				if (event.key === "Escape") closeMobileMenu();
			}}
		>
			{NAV_MENUS.map((menu) =>
				"url" in menu ? (
					<div key={menu.id} className="senly-accordion__item">
						<a
							href={menu.url}
							onClick={closeMobileMenu}
							className="senly-accordion__trigger"
						>
							{menu.text}
						</a>
					</div>
				) : (
					<AccordionItem key={menu.id} value={menu.id}>
						<AccordionTrigger>{menu.text}</AccordionTrigger>
						<AccordionContent>
							<MenuGroups menu={menu} mobile />
						</AccordionContent>
					</AccordionItem>
				),
			)}
		</Accordion>
	);
}
