import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
	files: 'out/test/**/*.test.js',
	version: '1.140.0',
	workspaceFolder: 'src/test/fixtures',
	installExtensions: ['fujidana.spec-data'],
});
