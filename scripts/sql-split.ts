export function splitSqlQuery(sql: string): string[] {
	const statements: string[] = [];
	let current = "";
	let inSingle = false;
	let inDouble = false;
	let inLineComment = false;
	let inBlockComment = false;
	let triggerDepth = 0;

	const upper = sql.toUpperCase();
	const isWordChar = (ch: string | undefined): boolean => ch !== undefined && /[A-Z0-9_]/.test(ch);
	const matchesWord = (index: number, word: string): boolean =>
		upper.startsWith(word, index) &&
		!isWordChar(upper[index - 1]) &&
		!isWordChar(upper[index + word.length]);

	for (let i = 0; i < sql.length; i += 1) {
		const ch = sql[i] ?? "";
		const next = sql[i + 1] ?? "";

		if (inLineComment) {
			current += ch;
			if (ch === "\n") inLineComment = false;
			continue;
		}
		if (inBlockComment) {
			current += ch;
			if (ch === "*" && next === "/") {
				current += next;
				i += 1;
				inBlockComment = false;
			}
			continue;
		}
		if (inSingle) {
			current += ch;
			if (ch === "'") {
				if (next === "'") {
					current += next;
					i += 1;
				} else {
					inSingle = false;
				}
			}
			continue;
		}
		if (inDouble) {
			current += ch;
			if (ch === '"') {
				if (next === '"') {
					current += next;
					i += 1;
				} else {
					inDouble = false;
				}
			}
			continue;
		}

		if (ch === "-" && next === "-") {
			current += "--";
			i += 1;
			inLineComment = true;
			continue;
		}
		if (ch === "/" && next === "*") {
			current += "/*";
			i += 1;
			inBlockComment = true;
			continue;
		}
		if (ch === "'") {
			current += ch;
			inSingle = true;
			continue;
		}
		if (ch === '"') {
			current += ch;
			inDouble = true;
			continue;
		}

		if (matchesWord(i, "BEGIN")) {
			triggerDepth += 1;
		} else if (matchesWord(i, "END") && triggerDepth > 0) {
			triggerDepth -= 1;
		}

		if (ch === ";" && triggerDepth === 0) {
			const trimmed = current.trim();
			if (trimmed.length > 0) {
				statements.push(trimmed);
			}
			current = "";
			continue;
		}

		current += ch;
	}

	const tail = current.trim();
	if (tail.length > 0) {
		statements.push(tail);
	}
	return statements;
}
