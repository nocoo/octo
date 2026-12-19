import { vi } from "bun:test";

const originals = new WeakMap<D1Database, D1Database["batch"]>();

export function spyBusinessBatch(db: D1Database) {
	const original = originals.get(db) ?? db.batch.bind(db);
	originals.set(db, original);
	const business = vi.fn(original);
	vi.spyOn(db, "batch").mockImplementation(((statements: D1PreparedStatement[]) => {
		const first = statements[0] as unknown as { sql: string } | undefined;
		return first?.sql.trimStart().startsWith("INSERT INTO audit_log")
			? original(statements)
			: business(statements);
	}) as typeof db.batch);
	return business;
}
