'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { curateProfessionCatalogRows } = require('../services/professions');
const { projectParkStaffSchedulePayload } = require('../services/parkStaffScheduleProjection');

const HR_PAGE_CODE = fs.readFileSync(path.join(__dirname, '..', 'js', 'hr-page.js'), 'utf8');

function between(source, startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    const end = source.indexOf(endMarker, start + startMarker.length);
    assert.ok(start >= 0, `Missing source marker: ${startMarker}`);
    assert.ok(end > start, `Missing source marker: ${endMarker}`);
    return source.slice(start, end);
}

function loadClientHelper() {
    const context = {};
    vm.createContext(context);
    vm.runInContext(between(HR_PAGE_CODE, 'function professionCatalogRowStructureNodeId(', 'function professionStructureNodeId('),
        context, { filename: 'js/hr-page.js#profession-catalog-structure-node' });
    return context.professionCatalogRowStructureNodeId;
}

// Mirrors the comparison in routes/staff.js validateStaffCreationCatalog.
function serverSelectionMatches(serverProfession, selection) {
    return (serverProfession.structureNodeId || null) === selection.structureNodeId
        && (serverProfession.schedulePlacement?.groupLabel || '') === selection.groupLabel
        && (serverProfession.schedulePlacement?.subgroupLabel || '') === selection.subgroupLabel;
}

test('staff creation sends the structure node that the Park-projected profession catalog exposes', () => {
    const [serverProfession] = curateProfessionCatalogRows([{
        id: 3, key: 'manager', title: 'Менеджер', department: 'Продажі', structure_node_id: 'top_manager', is_active: true
    }]).map(row => ({ ...row, schedulePlacement: { groupLabel: 'Рецепція', subgroupLabel: 'Менеджери' } }));
    assert.equal(serverProfession.structureNodeId, 'top_manager');

    // Park users read GET /api/hr/professions through the schedule recovery projection,
    // which keeps only the snake_case field.
    const [clientRow] = projectParkStaffSchedulePayload('hr', '/professions',
        { success: true, data: [serverProfession] }).data;
    assert.equal(Object.hasOwn(clientRow, 'structureNodeId'), false);

    const structureNodeId = loadClientHelper();
    const job = { structureNodeId: structureNodeId(clientRow), schedulePlacement: clientRow.schedulePlacement };
    const selection = {
        structureNodeId: job.structureNodeId,
        groupLabel: job.schedulePlacement?.groupLabel || '',
        subgroupLabel: job.schedulePlacement?.subgroupLabel || ''
    };
    assert.equal(serverSelectionMatches(serverProfession, selection), true);

    // The unprojected catalog and professions without a node keep working.
    assert.equal(structureNodeId(serverProfession), 'top_manager');
    assert.equal(structureNodeId({ structure_node_id: null }), null);
    assert.equal(structureNodeId({ structure_node_id: '' }), null);
});

test('staff creation dialog builds the catalog selection from the shared structure node helper', () => {
    const jobMapping = between(HR_PAGE_CODE, 'jobs = catalog.flatMap(item => {', 'const departments = professionDepartmentOptions(');
    assert.match(jobMapping, /structureNodeId: professionCatalogRowStructureNodeId\(item\)/);
    const selection = between(HR_PAGE_CODE, 'body.professionCatalogSelection = {', '};');
    assert.match(selection, /structureNodeId: job\.structureNodeId/);
});
