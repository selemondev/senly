export function FrameDots({ colored = false }: { colored?: boolean }) {
	return (
		<span aria-hidden="true" className="flex shrink-0 items-center gap-1.5">
			<span
				className={`size-2.5 rounded-full ${colored ? "bg-(--senly-color-destructive)" : "bg-current opacity-25"}`}
			/>
			<span
				className={`size-2.5 rounded-full ${colored ? "bg-(--senly-color-warning)" : "bg-current opacity-25"}`}
			/>
			<span
				className={`size-2.5 rounded-full ${colored ? "bg-(--senly-color-success)" : "bg-current opacity-25"}`}
			/>
		</span>
	);
}
