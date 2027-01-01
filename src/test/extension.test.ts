import * as assert from 'assert';

// You can import and use all API from the 'vscode' module
// as well as import your extension to test it
import * as vscode from 'vscode';
// import * as myExtension from '../../extension';

/*
 * TODO: Add tests for the following features:
 *
 * - Whether the database is updated after the document is changed
 * - Whether the database is cleared after the document is closed
 */

suite('Extension Test Suite', function () {
	vscode.window.showInformationMessage('Start all tests.');

	let document: vscode.TextDocument;
	let editor: vscode.TextEditor;
	let fixtureWorkspaceAdded = false;
	let meshScanLines: { header: vscode.TextLine; firstData: vscode.TextLine; lastData: vscode.TextLine };

	suiteSetup('Open a sample document', async function () {
		const extension = vscode.extensions.getExtension('fujidana.spec-log');
		assert.ok(extension, 'The spec-log extension is not available.');
		await extension.activate();

		const fixtureDirectoryUri = vscode.Uri.joinPath(extension.extensionUri, 'src', 'test', 'fixtures');
		const fixtureUri = vscode.Uri.joinPath(fixtureDirectoryUri, 'fixture_1.tlog');
		if (!vscode.workspace.getWorkspaceFolder(fixtureUri)) {
			console.log('Adding the fixture folder to the workspace.');
			fixtureWorkspaceAdded = vscode.workspace.updateWorkspaceFolders(0, 0, {
				uri: fixtureDirectoryUri,
				name: 'spec-log fixtures',
			});
		}

		document = await vscode.workspace.openTextDocument(fixtureUri);
		editor = await vscode.window.showTextDocument(document);

		const lines = document.getText().split(/\r?\n/);
		const meshHeaderLine = lines.findIndex(line => /^Scan\s+2\s/.test(line));
		assert.ok(meshHeaderLine >= 0, 'The mesh scan header is missing from the fixture.');
		const meshDataStartLine = lines.findIndex((line, index) => index > meshHeaderLine && /^\s*0/.test(line));
		assert.ok(meshDataStartLine >= 0, 'The first mesh data row is missing from the fixture.');
		const meshDataEndLine = lines.findIndex((line, index) => index > meshDataStartLine && /^\s*14/.test(line));
		assert.ok(meshDataEndLine >= 0, 'The last mesh data row is missing from the fixture.');
		meshScanLines = {
			header: document.lineAt(meshHeaderLine),
			firstData: document.lineAt(meshDataStartLine),
			lastData: document.lineAt(meshDataEndLine)
		};
	});

	suiteTeardown('Close the sample document', async function () {
		if (vscode.window.activeTextEditor === editor) {
			await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		}

		if (fixtureWorkspaceAdded) {
			vscode.workspace.updateWorkspaceFolders(0, 1);
		}
	});

	test('Basic test', function () {
		assert.strictEqual(document.languageId, 'spec-log');
	});

	test('Folding range test', async function () {
		const foldingRanges = await vscode.commands.executeCommand<vscode.FoldingRange[]>('vscode.executeFoldingRangeProvider', document.uri);
		assert.ok(foldingRanges?.length > 0, 'No folding ranges found in the document.');

		const meshScanFoldingRange = foldingRanges.find(range => {
			return range.start === meshScanLines.firstData.lineNumber && range.end === meshScanLines.lastData.lineNumber - 1;
		});
		assert.ok(meshScanFoldingRange, 'The folding range for the mesh scan data block is missing.');
	});

	test('Document symbols test', async function () {
		const documentSymbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri);
		assert.ok(documentSymbols?.length > 0, 'No document symbols found in the document.');

		const meshScanDocumentSymbol = flattenSymbols(documentSymbols)
			.find(symbol => symbol.name === 'Scan 2' && symbol.detail.startsWith('mesh'));
		assert.ok(meshScanDocumentSymbol, 'The document symbol for the mesh scan is missing.');
		assert.deepStrictEqual(
			rangeToArray(meshScanDocumentSymbol.selectionRange),
			rangeToArray(meshScanLines.header.range),
			'The selection range of the mesh scan symbol does not match the header line.',
		);
		assert.deepStrictEqual(
			rangeToArray(meshScanDocumentSymbol.range),
			rangeToArray(new vscode.Range(meshScanLines.header.range.start, meshScanLines.lastData.range.end)),
			'The range of the mesh scan symbol does not cover the header through the last data line.',
		);
	});

	test('Multiline command parsing test', async function () {
		const documentSymbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri);
		assert.ok(documentSymbols.every(symbol => symbol.hasOwnProperty('children')), 'The document symbol provider must return DocumentSymbol objects, not SymbolInformation objects.');
		assert.ok(documentSymbols, 'No document symbols returned.');

		const symbols = flattenSymbols(documentSymbols);
		const multilineCommand = symbols.find(symbol => symbol.name === '18.FOURC>');
		assert.ok(multilineCommand, 'The multiline command prompt was not parsed.');
		assert.strictEqual(multilineCommand.range.start.line, 19);
		assert.strictEqual(multilineCommand.range.end.line, 24);
		assert.ok(!symbols.some(symbol => /^(?:19|20|21)\.more>/.test(symbol.name)), 'Continuation lines must not become separate symbols.');
	});

	/*
	 * A workspace folder needs to be set for a document link in the form of 
	 * a relative path to be resolved correctly.
	 */
	test('Document links test', async function () {
		if (vscode.workspace.getWorkspaceFolder(document.uri) === undefined) {
			// assert.fail('The fixture workspace folder is not available.');
			this.skip();
		}

		const documentLinks = await vscode.commands.executeCommand<vscode.DocumentLink[]>('vscode.executeLinkProvider', document.uri);
		assert.ok(documentLinks, 'No document links returned.');
		assert.ok(documentLinks.length > 0, 'No document links found in the document.');
	});

	test('Code lens test', async function () {
		if (!vscode.extensions.getExtension('fujidana.spec-data')) {
			// The "preview graph" feature is enabled only when the "spec-data" extension is installed.
			// Therefore, we skip this test if the extension is not installed.
			console.log('The "spec-data" extension is not installed; skipping code lens test.');
			this.skip();
		}

		const codeLenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', document.uri);
		assert.ok(codeLenses, 'No code lenses returned.');
		assert.ok(codeLenses.length > 0, 'No code lenses found in the document.');
	});
});

function flattenSymbols(symbols: vscode.DocumentSymbol[]): vscode.DocumentSymbol[] {
	return symbols.flatMap(symbol => [symbol, ...flattenSymbols(symbol.children)]);
}

function rangeToArray(range: vscode.Range): number[] {
	return [
		range.start.line,
		range.start.character,
		range.end.line,
		range.end.character,
	];
}
