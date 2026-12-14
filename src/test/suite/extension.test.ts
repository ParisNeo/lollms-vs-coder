
import * as assert from 'assert';
import * as vscode from 'vscode';

/**
 * Smoke tests for the Lollms extension host.
 * Guards against regressions where the extension fails to activate at all.
 */
suite('Lollms extension smoke tests', () => {
    test('extension registers and is discoverable', () => {
        const ext = vscode.extensions.all.find(
            (e) => /lollms/i.test(e.id) || /lollms/i.test(e.packageJSON?.name || '')
        );
        assert.ok(ext, 'Lollms extension should be present in the extension host');
    });

    test('extension activates without throwing', async () => {
        const ext = vscode.extensions.all.find(
            (e) => /lollms/i.test(e.id) || /lollms/i.test(e.packageJSON?.name || '')
        );
        if (!ext) {
            // Nothing to activate in a bare host; treat as skipped rather than failed.
            return;
        }
        await ext.activate();
        assert.ok(ext.isActive, 'Lollms extension should be active after activate()');
    });
});
