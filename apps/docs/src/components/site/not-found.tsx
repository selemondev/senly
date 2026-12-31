import { House } from "lucide-react";

export function SenlyNotFound() {
	return (
		<main className="flex flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
			<title>Page not found | Senly</title>
			<meta name="robots" content="noindex" />
			<p className="font-mono text-sm text-fd-muted-foreground tabular-nums">
				404
			</p>
			<h1 className="text-2xl font-medium tracking-[-0.01em] text-balance text-fd-foreground">
				Page not found
			</h1>
			<p className="max-w-md text-pretty text-fd-muted-foreground">
				The page you are looking for might have been removed, had its name
				changed, or is temporarily unavailable.
			</p>
			<a
				href="/"
				className="mt-2 inline-flex h-9 items-center gap-2 rounded-lg bg-brand-deep px-4 text-sm font-medium text-white transition-[background-color,transform] duration-150 hover:bg-brand-deep/90 active:scale-[0.97]"
			>
				<House aria-hidden="true" className="size-4" />
				Back to home
			</a>
		</main>
	);
}
