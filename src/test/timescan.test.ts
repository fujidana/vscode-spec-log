import * as assert from 'assert';
import * as vscode from 'vscode';

suite('Folding Test Suite', function () {
	test('Sleeping countdown folding test', async function () {
		const extension = vscode.extensions.getExtension('fujidana.spec-log');
		assert.ok(extension, 'The spec-log extension is not available.');
		await extension.activate();

		const fixtureUri = vscode.Uri.joinPath(extension.extensionUri, 'src', 'test', 'fixtures', 'timescan_01.tlog');
		const fixtureDocument = await vscode.workspace.openTextDocument(fixtureUri);
		const foldingRanges = await vscode.commands.executeCommand<vscode.FoldingRange[]>('vscode.executeFoldingRangeProvider', fixtureDocument.uri);
		assert.ok(foldingRanges, 'No folding ranges returned for the timescan fixture.');

		const lineCount = fixtureDocument.lineCount;
		const sleepingStarts: number[] = [];
		for (let lineNumber = 0; lineNumber < lineCount; lineNumber++) {
			if (fixtureDocument.lineAt(lineNumber).text === 'Sleeping 50') {
				sleepingStarts.push(lineNumber);
			}
		}
		assert.strictEqual(sleepingStarts.length, 6, 'The fixture should contain six Sleeping countdowns.');

		const sleepingFoldingRanges = foldingRanges.filter(range => fixtureDocument.lineAt(range.start).text === 'Sleeping 50');
		assert.strictEqual(sleepingFoldingRanges.length, sleepingStarts.length, 'The detected folding ranges should have the same number of Sleeping countdowns.');

		for (const start of sleepingStarts) {
			let end = start;
			for (let lineNumber = start + 1; lineNumber < lineCount; lineNumber++) {
				const line = fixtureDocument.lineAt(lineNumber);
				if (line.isEmptyOrWhitespace) {
					continue;
				}
				if (/^Sleeping \d+$/.test(line.text)) {
					end = lineNumber;
					continue;
				}
				break;
			}

			assert.ok(
				foldingRanges.some(range => range.start === start && range.end === end - 1),
				`No folding range covers Sleeping lines ${start + 1}-${end}.`,
			);
		}
	});
});
