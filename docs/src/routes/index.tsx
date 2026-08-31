import { createFileRoute, Link } from "@tanstack/react-router";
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
							className="inline-flex min-h-10 items-center gap-2 rounded-md bg-fd-primary px-4 py-2 font-medium text-fd-primary-foreground text-sm outline-none transition-colors hover:bg-fd-primary/90 focus-visible:ring-2 focus-visible:ring-fd-ring focus-visible:ring-offset-2"
						>
							Read the docs
							<ArrowRight aria-hidden="true" className="size-4" />
						</Link>
						<a
							href="https://github.com/selemondev/senly"
							className="inline-flex min-h-10 items-center rounded-md border bg-fd-background px-4 py-2 font-medium text-sm outline-none transition-colors hover:bg-fd-accent hover:text-fd-accent-foreground focus-visible:ring-2 focus-visible:ring-fd-ring focus-visible:ring-offset-2"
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
						<nav
							aria-label="Documentation starting points"
							className="border-fd-border border-y"
						>
							<Link
								to="/docs/$"
								params={{ _splat: "" }}
								className="group flex items-center justify-between gap-6 border-fd-border border-b px-1 py-5 outline-none transition-colors hover:text-fd-primary focus-visible:ring-2 focus-visible:ring-fd-ring"
							>
								<span>
									<span className="block font-medium">Overview</span>
									<span className="mt-1 block text-fd-muted-foreground text-sm">
										Project scope and documentation boundaries
									</span>
								</span>
								<ArrowRight aria-hidden="true" className="size-4 shrink-0" />
							</Link>
							<Link
								to="/docs/$"
								params={{ _splat: "architecture" }}
								className="group flex items-center justify-between gap-6 border-fd-border border-b px-1 py-5 outline-none transition-colors hover:text-fd-primary focus-visible:ring-2 focus-visible:ring-fd-ring"
							>
								<span>
									<span className="block font-medium">Architecture</span>
									<span className="mt-1 block text-fd-muted-foreground text-sm">
										Package layers and dependency direction
									</span>
								</span>
								<ArrowRight aria-hidden="true" className="size-4 shrink-0" />
							</Link>
							<Link
								to="/docs/$"
								params={{ _splat: "packages" }}
								className="group flex items-center justify-between gap-6 border-fd-border border-b px-1 py-5 outline-none transition-colors hover:text-fd-primary focus-visible:ring-2 focus-visible:ring-fd-ring"
							>
								<span>
									<span className="block font-medium">Packages</span>
									<span className="mt-1 block text-fd-muted-foreground text-sm">
										Published modules and their responsibilities
									</span>
								</span>
								<ArrowRight aria-hidden="true" className="size-4 shrink-0" />
							</Link>
							<Link
								to="/docs/$"
								params={{ _splat: "development" }}
								className="group flex items-center justify-between gap-6 px-1 py-5 outline-none transition-colors hover:text-fd-primary focus-visible:ring-2 focus-visible:ring-fd-ring"
							>
								<span>
									<span className="block font-medium">Development</span>
									<span className="mt-1 block text-fd-muted-foreground text-sm">
										Local commands and contribution checks
									</span>
								</span>
								<ArrowRight aria-hidden="true" className="size-4 shrink-0" />
							</Link>
						</nav>
					</div>
				</section>
			</main>
		</HomeLayout>
	);
}
