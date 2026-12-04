import * as assert from 'assert';
import * as vscode from 'vscode';

suite('Test Suite for Scan Data with Countdown Timers', function () {
	let document: vscode.TextDocument;
	let fixtureWorkspaceAdded = false;

	suiteSetup('Open a sample document', async function () {
		const extension = vscode.extensions.getExtension('fujidana.spec-log');
		assert.ok(extension, 'The spec-log extension is not available.');
		await extension.activate();

		const fixtureDirectoryUri = vscode.Uri.joinPath(extension.extensionUri, 'src', 'test', 'fixtures');
		const fixtureUri = vscode.Uri.joinPath(fixtureDirectoryUri, 'timescan_01.tlog');
		if (!vscode.workspace.getWorkspaceFolder(fixtureUri)) {
			console.log('Adding the fixture folder to the workspace.');
			fixtureWorkspaceAdded = vscode.workspace.updateWorkspaceFolders(0, 0, {
				uri: fixtureDirectoryUri,
				name: 'spec-log fixtures',
			});
		}

		document = await vscode.workspace.openTextDocument(fixtureUri);
		await vscode.window.showTextDocument(document);
	});

	suiteTeardown('Close the sample document', async function () {
		vscode.window.visibleTextEditors.filter(editor =>
			editor.document === document || editor.document.uri.scheme === 'spec-log'
		).map(async editor => {
			await vscode.window.showTextDocument(editor.document);
			await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		});

		if (fixtureWorkspaceAdded) {
			vscode.workspace.updateWorkspaceFolders(0, 1);
		}
	});

	test('Folding range test', async function () {
		const foldingRanges = await vscode.commands.executeCommand<vscode.FoldingRange[]>('vscode.executeFoldingRangeProvider', document.uri);
		assert.ok(foldingRanges, 'No folding ranges returned for the timescan fixture.');
		console.log(foldingRanges.length);
		const lineCount = document.lineCount;
		const sleepingStarts: number[] = [];
		for (let lineNumber = 0; lineNumber < lineCount; lineNumber++) {
			if (document.lineAt(lineNumber).text === 'Sleeping 20') {
				sleepingStarts.push(lineNumber);
			}
		}
		const sleepingEndsWithoutCancel: number[] = [];
		for (let lineNumber = 0; lineNumber < lineCount; lineNumber++) {
			if (document.lineAt(lineNumber).text === 'Sleeping 1') {
				sleepingEndsWithoutCancel.push(lineNumber);
			}
		}
		assert.strictEqual(sleepingStarts.length, 6, 'The fixture should contain six Sleeping countdowns.');

		// Check if all folding ranges for Sleeping countdowns starts with 'Sleeping 20'.
		const sleepingFoldingRanges = foldingRanges.filter(range => document.lineAt(range.start).text === 'Sleeping 20');
		assert.strictEqual(sleepingFoldingRanges.length, sleepingStarts.length, 'The detected folding ranges should have the same number of Sleeping countdowns.');

		// Check if the line after the canceled countdown is 'Sleeping 10' instead of 'Sleeping 1'.
		const cancelledFoldingRange = sleepingFoldingRanges.pop();
		assert.strictEqual(document.lineAt(cancelledFoldingRange!.end + 1).text, 'Sleeping 10', 'The last folding range should end with Sleeping 10 (since it was canceled).');

		// Check if the line after the remaining folding ranges are 'Sleeping 1'.
		assert.ok(sleepingFoldingRanges.every(foldingRange => document.lineAt(foldingRange.end + 1).text === 'Sleeping 1'), 'The remaining folding ranges should end with Sleeping 1.');

		for (const start of sleepingStarts) {
			let end = start;
			for (let lineNumber = start + 1; lineNumber < lineCount; lineNumber++) {
				const line = document.lineAt(lineNumber);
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

	test('Code lens test', async function () {
		if (!vscode.extensions.getExtension('fujidana.spec-data')) {
			// The "preview graph" feature is enabled only when the "spec-data" extension is installed.
			// Therefore, we skip this test if the extension is not installed.
			console.log('The "spec-data" extension is not installed; skipping code lens test.');
			this.skip();
		}

		const codeLenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', document.uri);
		assert.strictEqual(codeLenses.length, 1, 'There should be one code lens for the timescan fixture.');

		const codeLens = codeLenses[0];
		await vscode.commands.executeCommand(codeLens.command!.command, ...codeLens.command!.arguments!);
		await new Promise(resolve => setTimeout(resolve, 200)); // Wait for the preview document to open.
		const previewDocument = vscode.workspace.textDocuments.find(doc => doc.uri.scheme === 'spec-log');
		assert.ok(previewDocument !== undefined, 'Preview document should be opened after executing the code lens command.');

		const lines = previewDocument.getText().split('\n');
		const NUMBER_LINE_REGEXP = /^\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?:\s+|$))+$/;
		assert.strictEqual(lines.length, 5 + 6, 'The preview document should contain exactly five headers and six data lines.');
		assert.ok(lines.every((line, lineIndex) => lineIndex < 5 || NUMBER_LINE_REGEXP.test(line)), 'All lines after the first five headers should match the expected number line format.');
	});
});
