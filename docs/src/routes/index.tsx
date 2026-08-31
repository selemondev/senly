import { createFileRoute, Link } from "@tanstack/react-router";
import { Card, Cards } from "fumadocs-ui/components/card";
import { buttonVariants } from "fumadocs-ui/components/ui/button";
import { HomeLayout } from "fumadocs-ui/layouts/home";
import { ArrowRight } from "lucide-react";
import { baseOptions } from "@/lib/layout.shared";

export const Route = createFileRoute("/")({
	component: Home,
});

function Home() {
	return (
		<HomeLayout {...baseOptions()}>
			<main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-6 py-16 sm:py-24">
				<section className="max-w-3xl">
					<p className="mb-5 font-medium text-fd-accent-foreground text-sm">
						Senly Engineering
					</p>
					<h1 className="text-balance font-semibold text-4xl tracking-tight sm:text-5xl">
						Documentation for the system behind mobile money billing.
					</h1>
					<p className="mt-6 max-w-2xl text-balance text-fd-muted-foreground text-lg leading-8">
						Read the architecture, package contracts, and development workflows
						for the Senly TypeScript monorepo.
					</p>
					<div className="mt-8 flex flex-wrap gap-3">
						<Link
							to="/docs/$"
							params={{ _splat: "" }}
							className={buttonVariants({
								variant: "primary",
								className: "min-h-11 gap-2 px-4 py-2",
							})}
						>
							Read the docs
							<ArrowRight aria-hidden="true" className="size-4" />
						</Link>
						<a
							href="https://github.com/selemondev/senly"
							className={buttonVariants({
								variant: "outline",
								className: "min-h-11 px-4 py-2",
							})}
						>
							View the repository
						</a>
					</div>
				</section>

				<section className="mt-20 border-fd-border border-t pt-10">
					<div className="grid gap-8 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
						<div>
							<h2 className="font-semibold text-2xl tracking-tight">
								Start with the repository map
							</h2>
							<p className="mt-3 max-w-md text-fd-muted-foreground leading-7">
								Learn the current package boundaries before you change a public
								contract.
							</p>
						</div>
						<nav aria-label="Documentation starting points">
							<Cards className="grid-cols-1 gap-3 sm:grid-cols-2">
								<Card
									href="/docs"
									title="Overview"
									description="Project scope and documentation boundaries"
								/>
								<Card
									href="/docs/architecture"
									title="Architecture"
									description="Package layers and dependency direction"
								/>
								<Card
									href="/docs/packages"
									title="Packages"
									description="Published modules and their responsibilities"
								/>
								<Card
									href="/docs/development"
									title="Development"
									description="Local commands and contribution checks"
								/>
							</Cards>
						</nav>
					</div>
				</section>
			</main>
		</HomeLayout>
	);
}
