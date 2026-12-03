'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { exportLocationConsoleRequest } = require('../services/locationConsoleDiagnostics');

async function main() {
    const [directory, request, ...extra] = process.argv.slice(2);
    if (!directory || !path.isAbsolute(directory) || !request || extra.length) {
        throw new Error('Usage: node export-location-console-diagnostics.js <absolute pilot state directory> <request ID or suffix>');
    }
    let events;
    try {
        events = JSON.parse(await fs.readFile(path.join(directory, 'diagnostics.json'), 'utf8'));
    } catch {
        throw new Error('Could not read the pilot diagnostic journal from that state directory.');
    }
    const report = exportLocationConsoleRequest(events, request);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
