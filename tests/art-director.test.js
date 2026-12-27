/**
 * tests/art-director.test.js — Art Director API Tests
 * Run: node --test tests/art-director.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { authRequest } = require('./helpers');

describe('Art Director', () => {
    let brandId;
    let contentId;

    it('GET /api/art-director/brand — list brand guidelines', async () => {
        const res = await authRequest('GET', '/api/art-director/brand');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(Array.isArray(res.data.guidelines));
    });

    it('POST /api/art-director/brand — create guideline', async () => {
        const res = await authRequest('POST', '/api/art-director/brand', {
            category: 'colors',
            title: 'Smoke Color',
            value: '#FF0000',
            description: 'Test brand color'
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success);
        brandId = res.data.guideline.id;
    });

    it('POST /api/art-director/brand — reject without required fields', async () => {
        const res = await authRequest('POST', '/api/art-director/brand', {
            category: 'colors'
        });
        assert.equal(res.status, 400);
    });

    it('DELETE /api/art-director/brand/:id — delete guideline', async () => {
        assert.ok(brandId, 'Need brand id');
        const res = await authRequest('DELETE', `/api/art-director/brand/${brandId}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    it('GET /api/art-director/templates — list content templates', async () => {
        const res = await authRequest('GET', '/api/art-director/templates');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(Array.isArray(res.data.templates));
    });

    it('GET /api/art-director/content — list content items', async () => {
        const res = await authRequest('GET', '/api/art-director/content');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(Array.isArray(res.data.items));
    });

    it('POST /api/art-director/content — create content item', async () => {
        const res = await authRequest('POST', '/api/art-director/content', {
            title: 'Smoke Content',
            category: 'social'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(res.data.item);
        contentId = res.data.item.id;
    });

    it('GET /api/art-director/content/stats — pipeline stats', async () => {
        const res = await authRequest('GET', '/api/art-director/content/stats');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(res.data.stats);
    });

    it('GET exact ID and PUT partial updates preserve omitted fields and clear explicit nulls', async () => {
        const path = `/api/art-director/content/${contentId}`;
        const original = await authRequest('GET', path);
        assert.equal(original.status, 200);
        assert.equal(original.data.item.id, contentId);
        const values = { category: 'print', assigned_to: 'QA', notes: 'QA notes', due_date: '2099-04-15' };
        assert.equal((await authRequest('PUT', path, values)).status, 200);
        const edited = await authRequest('PUT', path, { title: '  Updated  ' });
        assert.equal(edited.status, 200);
        assert.equal(edited.data.item.title, 'Updated');
        for (const [key, value] of Object.entries(values)) assert.equal(edited.data.item[key], value);
        const cleared = await authRequest('PUT', path, { assigned_to: null, notes: null, due_date: null });
        assert.equal(cleared.status, 200);
        for (const key of ['assigned_to', 'notes', 'due_date']) assert.equal(cleared.data.item[key], null);
        assert.equal(cleared.data.item.category, 'print');
    });

    it('rejects invalid create and edit values with field errors', async () => {
        for (const method of ['POST', 'PUT']) {
            const path = '/api/art-director/content' + (method === 'PUT' ? `/${contentId}` : '');
            const res = await authRequest(method, path, {
                title: '  ', category: 'invalid', priority: 'invalid', status: 'invalid'
            });
            assert.equal(res.status, 400);
            for (const key of ['title', 'category', 'priority', 'status']) assert.ok(res.data.errors[key]);
        }
    });

    it('serializes two decisions, reports the winner and logs only the actual transition', async () => {
        const path = `/api/art-director/content/${contentId}`;
        const change = (status) => authRequest('POST', `${path}/status`, { status });
        assert.equal((await change('published')).status, 400);
        assert.equal((await change('in_review')).status, 200);
        const results = await Promise.all([change('approved'), change('rejected')]);
        assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
        const status = results.find(r => r.status === 200).data.item.status;
        const conflict = results.find(r => r.status === 409).data;
        assert.equal(conflict.code, 'content_status_conflict');
        assert.equal(conflict.currentStatus, status);
        assert.equal((await change(status)).status, 409);
        const history = await authRequest('GET', `${path}/history`);
        const decisions = history.data.history.filter(entry => entry.from_status === 'in_review');
        assert.deepEqual(decisions.map(entry => entry.to_status), [status]);
        assert.equal((await change('draft')).status, 200);
    });

    it('DELETE /api/art-director/content/:id — delete content', async () => {
        assert.ok(contentId, 'Need content id');
        const res = await authRequest('DELETE', `/api/art-director/content/${contentId}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    it('GET /api/art-director/overview — dashboard', async () => {
        const res = await authRequest('GET', '/api/art-director/overview');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });
});
