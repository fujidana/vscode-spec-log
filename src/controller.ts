import * as vscode from 'vscode';

const LOG_SELECTOR = { language: 'spec-log' };
const WELCOME_LINE_REGEXP = /^(\s*)(Welcome to "spec" Release)/;
const PROMPT_LINE_REGEXP = /^([0-9]+\.[A-Z][A-Z0-9]*>)\s+(.*)\s*$/;
const SLEEPING_LINE_REGEXP = /^\s*Sleeping\s+\d+\s*$/;

/**
 * Regular expression that matches a line consisting of numbers and separating white spaces.
 * 
 * The following representations will be matched:
 * - integer: 123, -012, +0099
 * - digit: 1.0, -123.0, +123.02 (unmatched: .111, 12.)
 * - power of base 10: 1e3, -2.0E-03, +0.1e+0 (unmatched: 0.1e)
 */
const NUMBER_LINE_REGEXP = /^\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?:\s+|$))+$/;

/**
 * Regular expression that matches a line consisting of number, time or
 * date-and-time separated with white spaces. This matches the output of
 * `umv`-type commands.
 * 
 * The following representations will be matched:
 * - number
 *   - The same pattern as NUMBER_LINE_REGEXP.
 * - date
 *   - The fomart `date()` outputs, e.g., `Wed Jan 31 01:23:45 2024`
 *     - The format may depend on the Linux system on which spec is running. Only the format like the example above is supported.
 *   - ISO 8601 basic and extended formats, e.g., `2024-01-31T01:23:45+09:00`, `20240131T012345+0900`
 *     - The time zone can be omitted (though it is not compliant to ISO 8601).
 * - time
 *   - hours, minutes and seconds separated by a comma `:`, e.g., `01:23`, `1:23:45.7890`
 */
const UPDATE_LINE_REGEXP = new RegExp(
    '^\\s*(?:(?:' + [
        /[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/,
        /(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2} \d{1,2}:\d{2}:\d{2} \d{4}/,
        /\d+:\d{2}(?::\d{2})?(?:[,.]\d+)?/,
        /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[,.]\d+)?(?:Z|[+-]\d{2}(?::\d{2})?)?/,
        /\d{8}T\d{6}(?:Z|[+-]\d{2}\d{2}?)?/
    ].map(regexp => regexp.source).join('|') +
    ')(?:\\s+|$))+$'
);

/**
 * Regular expression that matches the first line of a scan.
 * 
 * The format of this line can be found in '_head' macro in standard.mac.
 * The following is an example of the line:
 * ```
 * Scan   1   Sat Apr 24 12:16:07 2021   **NO DATA FILE**  fourc  user = eh1user
 * Scan   1   Sat Apr 24 12:20:21 2021   file = align_sample.spec  fourc  user = eh1user
 * ```
 */
const SCAN_LINE_REGEXP = /^(Scan\s+(\d+)\s{3}(\S.*?)\s{3})(?:(file\s?=\s?)(\S.*?)|\*\*NO DATA FILE\*\*)\s{2}(\S.*?)\s{2}user\s?=\s?(\S.*)$/;

interface ParserSuccess {
    readonly foldingRanges: vscode.FoldingRange[];
    readonly documentSymbols: vscode.DocumentSymbol[];
    readonly documentLinks: vscode.DocumentLink[];
    readonly codeLenses: vscode.CodeLens[] | undefined;
}

type ParserResult = ParserSuccess | undefined;

// interface ParserSession {
//     promise: Promise<ParserResult>;
//     tokenSource: vscode.CancellationTokenSource | undefined;
// }

/** Main controller class */
export class Controller implements
    vscode.FoldingRangeProvider,
    vscode.DocumentSymbolProvider,
    vscode.DocumentLinkProvider<vscode.DocumentLink>,
    vscode.CodeLensProvider<vscode.CodeLens>,
    vscode.TextDocumentContentProvider {

    // private readonly parserSessionMap: Map<string, ParserSession> = new Map();
    private readonly parserResultMap: Map<string, ParserResult> = new Map();

    constructor(context: vscode.ExtensionContext) {

        /** Event handler triggered when a text document is opened (including when the language ID is manually changed). */
        const textDocumentDidOpenListener = (document: vscode.TextDocument) => {
            if (vscode.languages.match(LOG_SELECTOR, document)) {
                this.parserResultMap.set(document.uri.toString(), parseDocument(document));
            }
        };

        /** Event handler for when a text document is changed. */
        const textDocumentDidChangeListener = (event: vscode.TextDocumentChangeEvent) => {
            const document = event.document;
            if (vscode.languages.match(LOG_SELECTOR, document)) {
                this.parserResultMap.set(document.uri.toString(), parseDocument(document));
                this.revealEndAfterExternalChange(event);
            }
        };

        /** Event handler triggered when a text document is closed (including when the language ID is manually changed). */
        const textDocumentDidCloseListener = (document: vscode.TextDocument) => {
            if (vscode.languages.match(LOG_SELECTOR, document)) {
                this.parserResultMap.delete(document.uri.toString());
            }
        };

        // Parse all open documents here since the `onDidOpenTextDocument`
        // event is not fired when the extension is activated by opening a file
        // the extension supports.
        for (const document of vscode.workspace.textDocuments) {
            if (vscode.languages.match(LOG_SELECTOR, document)) {
                this.parserResultMap.set(document.uri.toString(), parseDocument(document));
            }
        }

        /** Callback function for the "Fold Level 2" command. */
        const foldLevel2CommandHandler = (...args: any[]) => {
            vscode.commands.executeCommand('editor.foldLevel2', ...args);
        };

        /** Callback function for the "Unfold All" command. */
        const unfoldAllCommandHandler = (...args: any[]) => {
            vscode.commands.executeCommand('editor.unfoldAll', ...args);
        };

        /** 
         * Callback function for the "Preview Scan Data" ("spec-log.editor.previewScanData") command. 
         * The command expects four arguments:
         * - URI of the log file
         * - range of a scan in the log file
         * - name of a scan
         * - index of a scan
         */
        const previewScanDataCommandHandler = async (...args: any[]) => {
            if (
                args.length === 4 &&
                args[0] instanceof vscode.Uri &&
                args[1] instanceof vscode.Range &&
                typeof args[2] === 'string' &&
                typeof args[3] === 'number'
            ) {
                // Get the base name of the log file.
                // In the case slash is not found, `lastSlashIndex` will be -1 and the whole path will be treated as basename, which is acceptable.
                const lastSlashIndex = args[0].path.lastIndexOf('/');
                const basename = args[0].path.substring(lastSlashIndex + 1);

                const uri = vscode.Uri.from({
                    scheme: 'spec-log',
                    path: `/spec-log Scan/${basename}/${args[2]} #${args[3]}`,
                    query: args[0].toString(),
                    fragment: JSON.stringify([args[1].start.line, args[1].start.character, args[1].end.line, args[1].end.character])
                });
                vscode.commands.executeCommand('vscode.openWith', uri, 'spec-data.preview.editor', { viewColumn: vscode.ViewColumn.Beside });
            }
        };

        // Register command handlers, providers, and event-callback functions.
        context.subscriptions.push(
            vscode.commands.registerCommand('spec-log.editor.foldLevel2', foldLevel2CommandHandler),
            vscode.commands.registerCommand('spec-log.editor.unfoldAll', unfoldAllCommandHandler),
            vscode.commands.registerCommand('spec-log.editor.previewScanData', previewScanDataCommandHandler),
            vscode.workspace.onDidOpenTextDocument(textDocumentDidOpenListener),
            vscode.workspace.onDidChangeTextDocument(textDocumentDidChangeListener),
            vscode.workspace.onDidCloseTextDocument(textDocumentDidCloseListener),
            vscode.languages.registerFoldingRangeProvider(LOG_SELECTOR, this),
            vscode.languages.registerDocumentSymbolProvider(LOG_SELECTOR, this),
            vscode.languages.registerDocumentLinkProvider(LOG_SELECTOR, this),
            vscode.languages.registerCodeLensProvider(LOG_SELECTOR, this),
            vscode.workspace.registerTextDocumentContentProvider('spec-log', this),
        );
    }

    // Required implementation of vscode.FoldingRangeProvider.
    public provideFoldingRanges(document: vscode.TextDocument, _context: vscode.FoldingContext, token: vscode.CancellationToken): vscode.ProviderResult<vscode.FoldingRange[]> {
        if (token.isCancellationRequested) { return; }

        return this.parserResultMap.get(document.uri.toString())?.foldingRanges;
    }

    // Required implementation of vscode.DocumentSymbolProvider.
    public provideDocumentSymbols(document: vscode.TextDocument, token: vscode.CancellationToken): vscode.ProviderResult<vscode.SymbolInformation[] | vscode.DocumentSymbol[]> {
        if (token.isCancellationRequested) { return; }

        return this.parserResultMap.get(document.uri.toString())?.documentSymbols;
    }

    // Required implementation of vscode.DocumentLinkProvider.
    public provideDocumentLinks(document: vscode.TextDocument, token: vscode.CancellationToken): vscode.ProviderResult<vscode.DocumentLink[]> {
        if (token.isCancellationRequested) { return; }

        return this.parserResultMap.get(document.uri.toString())?.documentLinks;
    }

    // Required implementation of vscode.DocumentLinkProvider.
    public provideCodeLenses(document: vscode.TextDocument, token: vscode.CancellationToken): vscode.ProviderResult<vscode.CodeLens[]> {
        if (token.isCancellationRequested) { return; }

        return this.parserResultMap.get(document.uri.toString())?.codeLenses;
    }

    // Required implementation of vscode.TextDocumentContentProvider.
    public async provideTextDocumentContent(uri: vscode.Uri, token: vscode.CancellationToken): Promise<string | undefined> {
        if (token.isCancellationRequested) { return undefined; }

        if (uri.scheme === 'spec-log') {
            try {
                const logFileUri = vscode.Uri.parse(uri.query);
                const rangeArray = JSON.parse(uri.fragment) as [number, number, number, number];
                const document = await vscode.workspace.openTextDocument(logFileUri);
                const lines = document.getText(new vscode.Range(...rangeArray)).split(/\r?\n/);
                // Prepend a mode line for the preview editor to recognize the
                // content as CSV column data.
                // Also, filter out lines that do not match the pattern of a
                // line consisting of numbers and separating white spaces (for
                // example, empty lines and count-down timers).
                return '# mode: csv-column\n' + lines.filter(
                    (line, index) => index < 4 || NUMBER_LINE_REGEXP.test(line)
                ).join('\n');
            } catch (error) {
                console.error('Failed to provide text document content for spec-log URI:', error);
            }
        }
        return undefined;
    }

    /**
     * Scroll to the end of the document after document updates by external
     * sources, if the last line was visible before the update.
     * Updates that replace or delete text are ignored; only text insertions 
     * are considered.
     * Currently, the extension assumes that the insertion is at the end of the
     * document, regardless of the actual insertion position.
     */
    private revealEndAfterExternalChange(event: vscode.TextDocumentChangeEvent): void {
        const scrollOnUpdate = vscode.workspace.getConfiguration('spec-log.editor').get<boolean>('scrollOnUpdate', true);
        if (
            !scrollOnUpdate ||
            event.reason !== undefined ||
            event.document.isDirty ||
            event.contentChanges.some(change => change.rangeLength !== 0)
        ) {
            return;
        }

        const insertedLineCount = event.contentChanges.reduce(
            (count, change) => count + change.text.split('\n').length - 1,
            0
        );
        const previousLastLine = event.document.lineCount - 1 - insertedLineCount;
        const lastLine = event.document.lineAt(event.document.lineCount - 1);

        for (const editor of vscode.window.visibleTextEditors) {
            if (editor.document.uri.toString() !== event.document.uri.toString()) {
                continue;
            }

            const wasLastLineVisible = editor.visibleRanges.some(range =>
                range.start.line <= previousLastLine && previousLastLine <= range.end.line
            );
            if (wasLastLineVisible) {
                editor.revealRange(lastLine.range);
            }
        }
    }

    /**
     * Collect information for code navigation/editing.
     * Cancellation token is integrated.
     */
    // private runParserSession(document: vscode.TextDocument): void {
    //     const uriString = document.uri.toString();

    //     // If the previous update session is still running, cancel it.
    //     this.parserSessionMap.get(uriString)?.tokenSource?.cancel();

    //     // Create a new update session.
    //     const tokenSource = new vscode.CancellationTokenSource();
    //     const newSession: ParserSession = { promise: new Promise(
    //         resolve => { resolve(parseDocument(document, tokenSource.token)); }
    //     ), tokenSource };
    //     newSession.promise.finally(() => {
    //         // Attach a callback to clean the cancellation token when update is finished.
    //         tokenSource.dispose();
    //         newSession.tokenSource = undefined;
    //     });
    //     this.parserSessionMap.set(uriString, newSession);
    // }
}

/**
 * Parse document.
 */
function parseDocument(document: vscode.TextDocument, token?: vscode.CancellationToken): ParserResult {
    if (token?.isCancellationRequested) { return; }

    const foldingRanges: vscode.FoldingRange[] = [];
    const documentSymbols: vscode.DocumentSymbol[] = [];
    const documentLinks: vscode.DocumentLink[] = [];

    // The CodeLens feature is enabled only when the "fujidana.spec-data" extension exists;
    // Fixed-width text data is supported since version 2.4.0 but currently
    // the extension version is not checked.
    const codeLenses = vscode.extensions.getExtension('fujidana.spec-data') ?
        <vscode.CodeLens[]>[] : undefined;

    const lineCount = document.lineCount;
    let counter = 0;
    let prevWelcome: { lineNumber: number, symbol: vscode.DocumentSymbol } | undefined;
    let prevPrompt: { lineNumber: number, symbol: vscode.DocumentSymbol } | undefined;
    let updateStart = -1;
    let updateEnd = -1;
    let sleepingStart = -1;
    let sleepingEnd = -1;

    /**
     * Helper function that updates the range for updating numbers.
     * This is called when a line that does not match the updating line pattern
     * is encountered or the parser reaches the end of the document.
     */
    const didEndUpdatingRange = () => {
        if (updateStart !== -1 && updateEnd - updateStart > 1) {
            foldingRanges.push(new vscode.FoldingRange(updateStart, updateEnd - 1));
        }
        updateStart = -1;
        updateEnd = -1;
    };

    /**
     * Helper function that updates the range for sleeping timer.
     * This is called when a line that does not match the sleeping line pattern
     * is encountered or the parser reaches the end of the document.
     */
    const didEndSleepingRange = () => {
        if (sleepingStart !== -1 && sleepingEnd - sleepingStart > 1) {
            foldingRanges.push(new vscode.FoldingRange(sleepingStart, sleepingEnd - 1));
        }
        sleepingStart = -1;
        sleepingEnd = -1;
    };

    /**
     * Helper function that registers the prompt blocks.
     * @param endLineNumber The line number where the prompt block ends.
     */
    const didEndPromptRange = (endLineNumber: number) => {
        if (prevPrompt && prevPrompt.lineNumber < endLineNumber) {
            foldingRanges.push(new vscode.FoldingRange(prevPrompt.lineNumber, endLineNumber));
            prevPrompt.symbol.range = new vscode.Range(prevPrompt.symbol.range.start, document.lineAt(endLineNumber).range.end);
        }
        // prevPrompt = undefined;
    };

    /**
     * Helper function that registers the welcome blocks.
     * @param endLineNumber The line number where the welcome block ends.
     */
    const didEndWelcomeRange = (endLineNumber: number) => {
        if (prevWelcome && prevWelcome.lineNumber < endLineNumber) {
            foldingRanges.push(new vscode.FoldingRange(prevWelcome.lineNumber, endLineNumber));
            prevWelcome.symbol.range = new vscode.Range(prevWelcome.symbol.range.start, document.lineAt(endLineNumber).range.end);
        }
        // prevWelcome = undefined;
    };

    let previousLine: vscode.TextLine | undefined;
    let currentLine: vscode.TextLine | undefined;

    for (let lineNumber = 0; lineNumber < lineCount; lineNumber++) {
        if (token?.isCancellationRequested) { return; }

        let matches: RegExpMatchArray | null;

        previousLine = currentLine;
        currentLine = document.lineAt(lineNumber);

        // Make continuous lines consisting of number and date-time foldable.
        if (UPDATE_LINE_REGEXP.test(currentLine.text)) {
            if (updateStart === -1) {
                updateStart = lineNumber;
            }
            updateEnd = lineNumber;
            continue;
        } else if (updateStart !== -1) {
            didEndUpdatingRange();
        }

        if ((matches = currentLine.text.match(PROMPT_LINE_REGEXP)) !== null) {
            // In case the line is a prompt like `123.SPEC>`...
            if (!prevWelcome) {
                // Create a dummy document symbol for welcome if it does not exist.
                // This happens when the log file is deleted or moved while spec is running.
                const range = new vscode.Range(0, 0, 0, 0);
                const symbol = new vscode.DocumentSymbol('session #0', '', vscode.SymbolKind.Enum, range, range);
                prevWelcome = { lineNumber: -1, symbol: symbol };
                documentSymbols.push(symbol);
            } else if (prevWelcome.lineNumber >= 0 && prevWelcome.symbol.children.length === 0) {
                // Make a block between "welcome" line and a line before the first prompt foldable.
                foldingRanges.push(new vscode.FoldingRange(prevWelcome.lineNumber + 1, lineNumber - 1));
            }

            // Make the previous prompt block foldable.
            didEndPromptRange(lineNumber - 1);

            // Create a new prompt symbol. The range is modified later.
            const symbol = new vscode.DocumentSymbol(matches[1], matches[2], vscode.SymbolKind.EnumMember, currentLine.range, currentLine.range);
            prevWelcome.symbol.children.push(symbol);
            prevPrompt = { lineNumber: lineNumber, symbol: symbol };
        } else if ((matches = currentLine.text.match(WELCOME_LINE_REGEXP)) !== null && previousLine && previousLine.isEmptyOrWhitespace) {
            // In case the line is a welcome message like `Welcome to "spec" Release`,
            // which means spec has just started.

            // Update the range of previous prompt symbol and welcome symbol.
            didEndPromptRange(lineNumber - 2);
            didEndWelcomeRange(lineNumber - 2);

            // Create a new welcome symbol. The range is modified later.
            const range = new vscode.Range(previousLine.range.start, currentLine.range.end);
            const symbol = new vscode.DocumentSymbol(`session #${++counter}`, '', vscode.SymbolKind.Enum, range, range);
            documentSymbols.push(symbol);
            prevWelcome = { lineNumber: lineNumber - 1, symbol: symbol };
            prevPrompt = undefined;
        } else if ((matches = currentLine.text.match(SCAN_LINE_REGEXP)) !== null) {
            // In case the line is the header of a scan data block starting with `Scan 1   ...`
            const scanLineRange = currentLine.range;

            // Make a link if a file path is found in the scan header line.
            if (matches[5] && matches[5].length > 0) {
                const range = new vscode.Range(lineNumber, matches[1].length + matches[4].length, lineNumber, matches[1].length + matches[4].length + matches[5].length);
                let workspaceFolder: vscode.WorkspaceFolder | undefined;
                if (matches[5].startsWith('/')) {
                    documentLinks.push(new vscode.DocumentLink(range, vscode.Uri.file(matches[5])));
                } else if ((workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri)) !== undefined) {
                    documentLinks.push(new vscode.DocumentLink(range, vscode.Uri.joinPath(workspaceFolder.uri, matches[5])));
                }
            }

            // Consume the continuous lines if they consists of numeric values only.
            if (lineNumber + 5 < lineCount && document.lineAt(lineNumber + 2).isEmptyOrWhitespace && /\s*#/.test(document.lineAt(lineNumber + 3).text)) {
                const scanCommandStr = document.lineAt(lineNumber + 1).text;
                let scanEndLineNumber = lineNumber + 4;
                for (lineNumber += 4; lineNumber < lineCount; lineNumber++) {
                    currentLine = document.lineAt(lineNumber);

                    if (NUMBER_LINE_REGEXP.test(currentLine.text)) {
                        // Regular numeric lines.
                        didEndSleepingRange();
                        scanEndLineNumber = lineNumber;
                    } else if (lineNumber + 1 < lineCount && currentLine.isEmptyOrWhitespace && SLEEPING_LINE_REGEXP.test(document.lineAt(lineNumber + 1).text)) {
                        // Empty line followed by a countdown timer line.
                        currentLine = document.lineAt(++lineNumber);
                        if (sleepingStart === -1) {
                            sleepingStart = lineNumber;
                        }
                        sleepingEnd = lineNumber;
                        scanEndLineNumber = lineNumber;
                    } else if (sleepingStart !== -1 && currentLine.isEmptyOrWhitespace) {
                        // Empty line following the countdown timer line but
                        // not followed by another countdown timer line.
                        // This means the countdown timer block has ended but
                        // scan data block has not ended yet.
                        didEndSleepingRange();
                    } else if (currentLine.isEmptyOrWhitespace || PROMPT_LINE_REGEXP.test(currentLine.text)) {
                        // Empty line independent of any countdown timer lines or a prompt line.
                        // Sata block parsing is finished.
                        break;
                    } else {
                        // Non-empty but non-numeric line.
                        // Sometimes error messages are printed in the middle
                        // of scan data block. 
                        // Scan block parsing is cotinued.
                        didEndSleepingRange();
                    }
                }
                didEndSleepingRange();

                // Move back to the last line of the scan data block.
                lineNumber = scanEndLineNumber;
                currentLine = document.lineAt(lineNumber);

                const scanWholeRange = new vscode.Range(scanLineRange.start, currentLine.range.end);

                // Create a folding range for the scan data block.
                if (scanLineRange.start.line + 4 < lineNumber - 2) {
                    foldingRanges.push(new vscode.FoldingRange(scanLineRange.start.line + 4, lineNumber - 1));
                }

                // Create a document symbol for the scan data block.
                prevPrompt?.symbol.children.push(
                    new vscode.DocumentSymbol(`Scan ${matches[2]}`, scanCommandStr, vscode.SymbolKind.Number, scanWholeRange, scanLineRange)
                );

                // Create a code lens for the scan data block if the extension for previewing data is installed.
                codeLenses?.push(new vscode.CodeLens(scanLineRange, {
                    command: 'spec-log.editor.previewScanData',
                    title: 'Preview Scan Data',
                    arguments: [document.uri, scanWholeRange, matches[5] ?? '**NO DATA FILE**', parseInt(matches[2], 10)],
                }));
            }
        }
    }

    didEndUpdatingRange();
    if (lineCount > 0) {
        didEndPromptRange(lineCount - 1);
        didEndWelcomeRange(lineCount - 1);
    }

    return { foldingRanges, documentSymbols, documentLinks, codeLenses };
}
