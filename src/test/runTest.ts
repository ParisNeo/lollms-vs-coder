
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

/**
 * Entry point for the VSCode extension test runner.
 * Invoked by `npm test` → `node ./out/test/runTest.js`.
 *
 * Downloads a VS Code instance, loads the compiled extension from ./out, and
 * executes the mocha suite defined in ./out/test/suite/index.js.
 */
async function main(): Promise<void> {
    try {
        const extensionDevelopmentPath = path.resolve(__dirname, '../../');
        const extensionTestsPath = path.resolve(__dirname, './suite/index');

        await runTests({
            extensionDevelopmentPath,
            extensionTestsPath,
            // Keep the test window quiet and non-disruptive.
            launchArgs: ['--disable-extensions', '--disable-gpu']
        });
    } catch (err) {
        console.error('Failed to run test suite:', err);
        process.exit(1);
    }
}

main();
