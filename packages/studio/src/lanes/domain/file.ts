export class DomainFile {
	constructor(
		readonly bytes: Uint8Array,
		readonly contentType: string,
		readonly filename: string,
	) {}
}
