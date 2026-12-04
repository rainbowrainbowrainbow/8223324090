'use strict';

const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { ProductionBlockError, stableJson } = require('./production-block-policy');

function invalid(message) {
    return new ProductionBlockError(message, 'PRODUCTION_BLOCK_LOCK_MANUAL_REVIEW');
}

function powershell(script) {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true, encoding: 'utf8', timeout: 20000 });
    if (result.status !== 0 || result.error) throw invalid('Cannot establish local Windows lock ownership');
    return result.stdout.trim();
}

function hostIdentity() {
    const id = process.platform === 'win32'
        ? powershell("(Get-ItemProperty -ErrorAction Stop -LiteralPath 'HKLM:\u005cSOFTWARE\u005cMicrosoft\u005cCryptography').MachineGuid")
        : fs.readFileSync('/etc/machine-id', 'utf8').trim();
    if (!/^[a-f0-9-]{32,36}$/i.test(id)) throw invalid('Cannot establish a stable local lock host');
    return createHash('sha256').update([process.platform, os.hostname(), id].join('\0')).digest('hex');
}

function processStart(pid) {
    if (process.platform === 'win32') {
        const result = powershell("$p = Get-CimInstance -ErrorAction Stop -ClassName Win32_Process -Filter 'ProcessId = "
            + pid + "'; if ($null -eq $p) { 'absent' } else { $p.CreationDate.ToUniversalTime().Ticks }");
        if (result === 'absent') return null;
        if (!/^\d{16,20}$/.test(result)) throw invalid('Cannot establish the Windows process start time');
        return result;
    }
    if (process.platform !== 'linux') throw invalid('Automatic lock recovery is not supported on this OS');
    const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    let stat;
    try { stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8'); } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ESRCH') return null;
        throw error;
    }
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    if (!/^\d+$/.test(ticks)) throw invalid('Cannot establish the Linux process start time');
    return boot + ':' + ticks;
}

let localHost, localStart;

function lockIdentity() {
    const started = localStart ??= processStart(process.pid);
    if (!started) throw invalid('Cannot establish this controller process start time');
    return { version: 1, host: localHost ??= hostIdentity(), pid: process.pid, started, token: randomUUID() };
}

function takeLock(file, identity) {
    let fd;
    try { fd = fs.openSync(file, 'wx', 0o600); } catch (error) {
        if (error.code === 'EEXIST') throw new ProductionBlockError(
            'This production block already has an in-flight operation', 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS');
        throw error;
    }
    try {
        fs.writeFileSync(fd, stableJson(identity));
        fs.fsyncSync(fd);
    } catch (error) {
        fs.closeSync(fd);
        fs.unlinkSync(file);
        throw error;
    }
    fs.closeSync(fd);
}

function checkOwner(file, dependencies = {}) {
    let bytes, owner;
    try {
        if (!fs.lstatSync(file).isFile()) throw new Error();
        bytes = fs.readFileSync(file);
        owner = JSON.parse(bytes);
    } catch {
        throw invalid('Execution lock is absent, nonlocal, or legacy; reconcile it manually');
    }
    if (owner?.version !== 1 || !/^[a-f0-9]{64}$/.test(owner.host)
        || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || owner.pid > 2147483647
        || !/^(?:\d{16,20}|[a-f0-9-]{36}:\d+)$/.test(owner.started)
        || !/^[a-f0-9-]{36}$/.test(owner.token)) throw invalid('Malformed or legacy lock requires manual reconciliation');
    if (owner.host !== (dependencies.hostIdentity || hostIdentity)()) throw invalid('Lock belongs to a different host');
    if ((dependencies.processStart || processStart)(owner.pid) === owner.started) {
        throw new ProductionBlockError('The original lock owner is still running', 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS');
    }
    return bytes;
}

function assertUnchanged(file, bytes) {
    if (!fs.readFileSync(file).equals(bytes)) throw invalid('Execution lock changed during recovery');
}

module.exports = { lockIdentity, takeLock, checkOwner, assertUnchanged };
