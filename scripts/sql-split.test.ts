import { describe, expect, it } from "bun:test";
import { splitSqlQuery } from "./sql-split";

describe("splitSqlQuery", () => {
	it("splits basic statements and preserves quoted semicolons and comments", () => {
		const sql = [
			"-- leading comment;",
			"INSERT INTO t VALUES ('a;b', 'it''s;ok');",
			'SELECT "col;name", "esc""quote" FROM t; /* block; comment */',
			"SELECT 1",
		].join("\n");
		expect(splitSqlQuery(sql)).toEqual([
			"-- leading comment;\nINSERT INTO t VALUES ('a;b', 'it''s;ok')",
			'SELECT "col;name", "esc""quote" FROM t',
			"/* block; comment */\nSELECT 1",
		]);
	});

	it("keeps CREATE TRIGGER BEGIN...END blocks intact", () => {
		const sql =
			"CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO log VALUES (1); UPDATE meta SET n = 2; END; SELECT 3;";
		expect(splitSqlQuery(sql)).toEqual([
			"CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO log VALUES (1); UPDATE meta SET n = 2; END",
			"SELECT 3",
		]);
	});
});
