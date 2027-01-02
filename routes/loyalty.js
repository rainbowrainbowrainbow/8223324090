/**
 * routes/loyalty.js — Loyalty tiers, discount codes, and proposals
 *
 * LLM HINT: Manages loyalty program tiers (auto-assigned by bookings/spent),
 * discount codes (with validation for bookings), and discount proposals.
 * Tables: loyalty_tiers, customers, discount_codes, discount_usage, discount_proposals.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { authenticateToken, canUseAction, requireAction, requirePageCapability, userHasAnyRole } = require('../middleware/auth');
const { requireParkRecords } = require('../middleware/businessScopeGuard');
const { redactRevenueFieldKeys } = require('../services/revenueAccessPolicy');

const { businessContextFromRequest, pushBusinessScopeCondition, requireBusinessContext, requireBusinessScope,
    requireWritableBusinessScope, resolveBusinessScope } = require('../services/businessContext');
const promo = require('../services/promotions');
const log = createLogger('Loyalty');
const directory = requirePageCapability('/promos');
const manage = [directory,requireAction('promos.manage')];
const report = [directory,requireAction('promos.report')];
const apply = requireAction('promos.apply');

function scoped(req, res, next) {
    req.promoContext = businessContextFromRequest(req);
    if (requireBusinessContext(req,res,req.promoContext)) next();
}
const actor = req => String(req.user.username || req.user.id || 'system').slice(0,100);

function replyError(res, error) {
    if (error.code === '23505') return res.status(409).json({error:'Промокод уже існує.'});
    if (error.code?.startsWith('promo_')) return res.status(error.status).json({error:error.message,code:error.code});
    log.error('Promotion request failed',error);
    res.status(500).json({error:'Не вдалося обробити промокод.'});
}

async function validateRule(req,res,next) {
    try {
        const {id} = req.params;
        const context=req.promoContext;
        const old=id ? (await pool.query('SELECT *,value::float8 AS value,valid_from::text,valid_until::text FROM discount_codes WHERE id=$1 AND business_context=$2',[id,context])).rows[0] : {};
        if (!old) return res.status(404).json({error:'Промокод не знайдено.'});
        const body=req.body;
        const rule={...old,...body};
        const code=promo.cleanCode(body.code ?? old.public_code ?? old.code);
        if (!/^[\p{L}0-9_-]{1,40}$/u.test(code) || !String(rule.name || '').trim() || String(rule.name).length>200) promo.fail('name','Вкажіть назву й код без пробілів (до 40 символів).');
        const {exactDiscounts}=await promo.loadSettings(pool,context);
        // With the switch off again, a stored 12.5% may still be renamed or paused, only not entered anew.
        const keptPercent=exactDiscounts===false && old.type==='percent' && rule.value===old.value;
        if (rule.type==='percent' && (exactDiscounts || keptPercent)) {
            rule.value=promo.percentBps(rule.value)/100;
            if (hasOwnBodyField(req,'value')) body.value=rule.value;
        } else if (!['percent','fixed'].includes(rule.type) || !Number.isInteger(rule.value) || rule.value < 1 || rule.value > (rule.type==='percent'?100:10000000)) promo.fail('value','Перевірте розмір знижки.');
        for (const key of ['min_order','max_uses','per_customer']) {
            if (rule[key]!=null && (!Number.isInteger(rule[key]) || rule[key]<(key==='min_order'?0:1) || rule[key]>100000000)) promo.fail('limit','Перевірте мінімальну суму й ліміти.');
        }
        for (const date of [rule.valid_from,rule.valid_until]) {
            if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date)) promo.fail('date','Перевірте дату.');
        }
        if (rule.valid_from && rule.valid_until && rule.valid_from>rule.valid_until) promo.fail('date','Дата завершення раніше початку.');
        if (body.is_active!=null && typeof body.is_active!=='boolean') promo.fail('active','Перевірте стан коду.');
        if (body.category && !['all','party','workshop','tickets','catalog'].includes(body.category)) promo.fail('category','Оберіть тип послуги.');
        const {rowCount}=await pool.query(`SELECT 1 FROM promotion_rules WHERE business_context=$1 AND upper(code)=$2
            AND (rule_id IS NULL OR rule_id<>COALESCE($3::bigint,-1))`,[context,code,id || null]);
        if (rowCount) promo.fail('duplicate','Промокод з таким кодом вже існує.',409);
        if (id) req.validatedDiscount = { type: old.type, value: old.value };
        req.publicCode=code;
        // Keep the historical globally unique storage column; the customer sees public_code.
        req.storageCode=context==='event_genix'?code:'@'+require('node:crypto').createHash('sha256').update(context+':'+code).digest('hex').slice(0,45);
        next();
    } catch(err) { replyError(res,err); }
}

async function validateProposal(req,res,next) {
    const id=req.body.discount_code_id;
    if (id!=null && !(await pool.query('SELECT 1 FROM discount_codes WHERE business_context=$1 AND id=$2',[req.promoContext,id])).rowCount) {
        return res.status(422).json({error:'Оберіть промокод цього бізнесу.'});
    }
    next();
}

// Customers of the selected business; changes need one active business.
function customerScope(req, res, next) {
    const scope = resolveBusinessScope(req);
    const allowed = req.method === 'GET'
        ? requireBusinessScope(req, res, scope) : requireWritableBusinessScope(req, res, scope);
    if (!allowed) return;
    req.loyaltyScope = scope;
    next();
}

function hasOwnBodyField(req, field) {
    return Object.prototype.hasOwnProperty.call(req.body || {}, field);
}

function requireRevenueForExplicitFields(...fields) {
    return (req, res, next) => {
        if (canUseAction(req.user, 'view_revenue')) return next();
        if (!fields.some(field => hasOwnBodyField(req, field))) return next();
        return res.status(403).json({ error: 'Insufficient permissions' });
    };
}

function requireLoyaltyRevenue(req, res, next) {
    if (canUseAction(req.user, 'view_revenue')) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
}

// Owner decision 2026-12-24 (Т9-09): only leaders delete tiers and discounts.
const LOYALTY_DELETE_ROLES = ['creator', 'director', 'vice_director', 'senior_manager'];

function requireLoyaltyDelete(req, res, next) {
    if (userHasAnyRole(req.user, LOYALTY_DELETE_ROLES)) return next();
    return res.status(403).json({ error: 'Видаляти рівні лояльності та знижки можуть лише керівники' });
}

function redactLoyaltyRevenueFields(value) {
    if (Array.isArray(value)) return value.map(redactLoyaltyRevenueFields);
    if (!value || typeof value !== 'object') return redactRevenueFieldKeys(value);
    if (value instanceof Date || Buffer.isBuffer(value)) return value;

    const isDiscountRecord = ['percent', 'fixed'].includes(value.type)
        && (Object.prototype.hasOwnProperty.call(value, 'code') || Object.prototype.hasOwnProperty.call(value, 'value'));
    const shaped = {};
    for (const [key, nestedValue] of Object.entries(value)) {
        if (key === 'min_order') continue;
        if (key === 'value' && isDiscountRecord) continue;
        shaped[key] = redactLoyaltyRevenueFields(nestedValue);
    }
    return redactRevenueFieldKeys(shaped);
}

function shapeLoyaltyRevenueResponse(req, res, next) {
    if (canUseAction(req.user, 'view_revenue')) return next();
    const sendJson = res.json.bind(res);
    res.json = payload => sendJson(redactLoyaltyRevenueFields(payload));
    return next();
}

// Only accept decimal amounts on the public preview routes. Number() alone also
// accepts arrays, booleans and hexadecimal strings as prices.
function validateQuoteAmount(value) {
    const decimal = typeof value === 'string' && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim());
    if ((!decimal && typeof value !== 'number') || !Number.isFinite(Number(value)) || Number(value) < 0) {
        promo.fail('amount', 'Перевірте вартість послуг.');
    }
}

function validTierDiscount(value) {
    if (value === undefined) return true;
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
    return Number.isInteger(value) && value >= 0 && value <= 100;
}

// All loyalty routes require authentication
router.use(authenticateToken);
router.use('/promos', scoped);
router.use('/tiers', requireParkRecords({ sharedRead: true }));
router.post('/promos/quote', apply, async (req,res) => {
    const {code,category,bookingId,originalPrice,eligiblePrice,customerId,items,admissionTicket,discountCodes}=req.body;
    try {
        const context=req.promoContext;
        let quote;
        if (items || admissionTicket) {
            if (!canUseAction(req.user,'payments.create')) return res.status(403).json({error:'Немає доступу до каси.'});
            quote=await require('../services/payments/promotionQuote').preview(pool,{businessContext:context,code,customerId,items,admissionTicket,discountCodes});
        } else {
            validateQuoteAmount(originalPrice);
            if (eligiblePrice != null) validateQuoteAmount(eligiblePrice);
            quote=await promo.quoteBooking(pool,{code,customerId,category,bookingId,originalPrice,eligiblePrice,businessContext:context});
        }
        const {sourceName,applicable,ruleId,terms,customerId:quotedCustomer,...publicQuote}=quote;
        res.json(publicQuote);
    } catch(err) { replyError(res,err); }
});
router.use(shapeLoyaltyRevenueResponse);

router.get('/promos', requireLoyaltyRevenue, report, async (req,res) => {
    try {
        const args=[req.promoContext];
        const settings=await promo.loadSettings(pool,req.promoContext);
        const history=await pool.query(`SELECT changed_at,actor,previous,current_value FROM promotion_history
            WHERE business_context=$1 AND rule_id IS NULL ORDER BY id DESC LIMIT 20`,args);
        res.json({today:promo.todayKyiv(),...settings,
            canManage:canUseAction(req.user,'promos.manage'),
            canSwitchExact:canUseAction(req.user,'promos.manage') && canUseAction(req.user,'manage_settings'),history:history.rows});
    } catch(err) { replyError(res,err); }
});

router.put('/promos/cap', requireLoyaltyRevenue, manage, async (req,res) => {
    try {
        const {capPercent}=req.body;
        if (!Number.isInteger(capPercent) || capPercent<1 || capPercent>99) promo.fail('cap','Вкажіть межу від 1 до 99%.');
        await pool.query(`INSERT INTO promotion_settings(business_context,cap_percent,changed_by) VALUES($1,$2,$3)
          ON CONFLICT(business_context) DO UPDATE SET cap_percent=$2, changed_by=$3`,[req.promoContext,capPercent,actor(req)]);
        res.json({capPercent});
    } catch(err) { replyError(res,err); }
});

// Whole-hryvnia or exact percentages for new discounts of one business. Saved bookings keep the rule they were priced with.
// It changes how money is rounded, so editing codes is not enough: this is a setting of the owner and the director.
router.put('/promos/exact', requireLoyaltyRevenue, manage, requireAction('manage_settings'), async (req,res) => {
    try {
        const {enabled}=req.body;
        if (typeof enabled!=='boolean') promo.fail('exact','Вкажіть, увімкнути чи вимкнути копійки.');
        const {exactDiscounts}=await promo.loadSettings(pool,req.promoContext);
        if (exactDiscounts===null) promo.fail('exact','База ще не вміє зберігати копійки. Спершу потрібне оновлення.',409);
        await pool.query(`INSERT INTO promotion_settings(business_context,exact_discounts,changed_by) VALUES($1,$2,$3)
          ON CONFLICT(business_context) DO UPDATE SET exact_discounts=$2, changed_by=$3`,[req.promoContext,enabled,actor(req)]);
        res.json({exactDiscounts:enabled});
    } catch(err) { replyError(res,err); }
});

router.get('/promos/:id/report', requireLoyaltyRevenue, report, async (req,res) => {
    try {
        const args=[req.promoContext,req.params.id];
        const {rows}=await pool.query(`WITH uses AS (
           SELECT state,source_name,original_minor,discount_minor,returned_minor,expires_at FROM promotion_uses
              WHERE business_context=$1 AND rule_id=$2
           UNION ALL
           SELECT 'paid','Невідомо',original_price::bigint*100,discount_amount::bigint*100,0,NULL
             FROM discount_usage u JOIN discount_codes d ON d.id=u.discount_code_id
             WHERE d.business_context=$1 AND d.id=$2
         ) SELECT source_name, count(*) FILTER(WHERE state IN ('paid','refunded'))::int AS payments,
           count(*) FILTER(WHERE state='cancelled' OR (state='reserved' AND expires_at<=clock_timestamp()))::int AS cancellations,
           count(*) FILTER(WHERE state='reserved' AND (expires_at IS NULL OR expires_at>clock_timestamp()))::int AS holds,
           COALESCE(sum(original_minor) FILTER(WHERE state IN ('paid','refunded')),0) AS gross,
           COALESCE(sum(discount_minor) FILTER(WHERE state IN ('paid','refunded')),0) AS savings,
           sum(returned_minor) AS refunds FROM uses GROUP BY source_name ORDER BY payments DESC`,args);
        const history=await pool.query(`SELECT changed_at,actor,previous,current_value FROM promotion_history
           WHERE business_context=$1 AND rule_id=$2 ORDER BY id DESC LIMIT 100`,args);
        res.json({sources:rows,history:history.rows});
    } catch(err) { replyError(res,err); }
});

// ─── LOYALTY TIERS ───────────────────────────────────────────────────────────

// GET /api/loyalty/tiers — Get all loyalty tiers, ordered by sort_order
router.get('/tiers', async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT * FROM loyalty_tiers ORDER BY sort_order ASC'
        );
        res.json(result.rows);
    } catch (err) {
        log.error('Get tiers error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/loyalty/tiers/:id — Update a tier
router.put('/tiers/:id', requireRevenueForExplicitFields('min_spent', 'discount_percent'), async (req, res) => {
    try {
        const { id } = req.params;
        const { name, min_bookings, min_spent, discount_percent, color } = req.body;

        const existing = await pool.query('SELECT id FROM loyalty_tiers WHERE id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Рівень лояльності не знайдено' });
        }

        if (!validTierDiscount(discount_percent)) {
            return res.status(400).json({ error: 'Знижка рівня має бути цілим числом від 0 до 100%.' });
        }

        const result = await pool.query(
            `UPDATE loyalty_tiers SET
                name = COALESCE($1, name),
                min_bookings = COALESCE($2, min_bookings),
                min_spent = COALESCE($3, min_spent),
                discount_percent = COALESCE($4, discount_percent),
                color = COALESCE($5, color)
             WHERE id = $6 RETURNING *`,
            [name, min_bookings, min_spent, discount_percent, color, id]
        );

        log.info(`Tier updated: ${id}`);
        res.json(result.rows[0]);
    } catch (err) {
        log.error('Update tier error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/loyalty/tiers — Create a new tier
router.post('/tiers', requireRevenueForExplicitFields('min_spent', 'discount_percent'), async (req, res) => {
    try {
        const { name, min_bookings, min_spent, discount_percent, color, sort_order } = req.body;

        if (!name) {
            return res.status(400).json({ error: 'Назва рівня обов\'язкова' });
        }

        if (!validTierDiscount(discount_percent)) {
            return res.status(400).json({ error: 'Знижка рівня має бути цілим числом від 0 до 100%.' });
        }

        const result = await pool.query(
            `INSERT INTO loyalty_tiers (name, min_bookings, min_spent, discount_percent, color, sort_order)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [name, min_bookings || 0, min_spent || 0, discount_percent || 0, color || '#888888', sort_order || 0]
        );

        log.info(`Tier created: ${result.rows[0].id} — ${name}`);
        res.status(201).json(result.rows[0]);
    } catch (err) {
        log.error('Create tier error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/loyalty/tiers/:id — Delete a tier (only if no customers use it)
router.delete('/tiers/:id', requireLoyaltyDelete, async (req, res) => {
    try {
        const { id } = req.params;

        // Check if any customers reference this tier
        const usage = await pool.query(
            'SELECT COUNT(*)::int AS count FROM customers WHERE loyalty_tier_id = $1',
            [id]
        );
        if (usage.rows[0].count > 0) {
            return res.status(409).json({
                error: `Неможливо видалити: ${usage.rows[0].count} клієнтів мають цей рівень`
            });
        }

        const result = await pool.query(
            'DELETE FROM loyalty_tiers WHERE id = $1 RETURNING *',
            [id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Рівень лояльності не знайдено' });
        }

        log.info(`Tier deleted: ${id}`);
        res.json({ success: true });
    } catch (err) {
        log.error('Delete tier error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ─── CUSTOMERS WITH LOYALTY ─────────────────────────────────────────────────

// GET /api/loyalty/customers — Get customers with loyalty info, paginated + segment filter
// Customer cards carry contacts, so they need the same access as the Clients page (Т10-06).
router.get('/customers', requirePageCapability('/customers'), customerScope, async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(Math.max(1, parseInt(req.query.limit) || 20), 100);
        const offset = (page - 1) * limit;
        const segment = req.query.segment; // new | loyal | vip | premium

        // X-11: archived customers stay out of the loyalty list.
        const params = [];
        const business = pushBusinessScopeCondition(params, req.loyaltyScope, 'c');
        const conditions = ['c.archived_at IS NULL', business];
        let idx = 2;

        if (segment) {
            conditions.push(`lt.name = $${idx++}`);
            params.push(segment);
        }

        const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const countResult = await pool.query(
            `SELECT COUNT(*)::int AS total FROM customers c
             LEFT JOIN loyalty_tiers lt ON c.loyalty_tier_id = lt.id
             ${where}`,
            params
        );
        const total = countResult.rows[0].total;
        // Counters must cover every customer, not only the loaded page.
        const tierResult = await pool.query(
            `SELECT COALESCE(lt.name, 'none') AS tier, COUNT(*)::int AS total
             FROM customers c
             LEFT JOIN loyalty_tiers lt ON c.loyalty_tier_id = lt.id
             WHERE c.archived_at IS NULL AND ${business}
             GROUP BY 1`,
            params.slice(0, 1)
        );
        const tierCounts = Object.fromEntries(tierResult.rows.map(row => [row.tier, row.total]));
        const orderBy = canUseAction(req.user, 'view_revenue')
            ? 'c.total_spent DESC'
            : 'c.updated_at DESC NULLS LAST, c.id DESC';

        const result = await pool.query(
            `SELECT c.*, c.total_spent::float8 AS total_spent, lt.name AS tier_name, lt.discount_percent, lt.color AS tier_color
             FROM customers c
             LEFT JOIN loyalty_tiers lt ON c.loyalty_tier_id = lt.id
             ${where}
             ORDER BY ${orderBy}
             LIMIT $${idx++} OFFSET $${idx++}`,
            [...params, limit, offset]
        );

        res.json({
            items: result.rows,
            total,
            tierCounts,
            page,
            limit,
            totalPages: Math.ceil(total / limit)
        });
    } catch (err) {
        log.error('Get loyalty customers error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ─── RECALCULATE ─────────────────────────────────────────────────────────────

// POST /api/loyalty/recalculate — Recalculate all customers' loyalty tiers
router.post('/recalculate', requireLoyaltyRevenue, customerScope, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Get all tiers ordered by requirements descending (highest first)
        const tiersResult = await client.query(
            'SELECT * FROM loyalty_tiers ORDER BY min_bookings DESC, min_spent DESC'
        );
        const tiers = tiersResult.rows;

        // Get all customers
        const params = [];
        const customersResult = await client.query(
            `SELECT id, total_bookings, total_spent FROM customers
             WHERE ${pushBusinessScopeCondition(params, req.loyaltyScope)}`, params
        );

        let updated = 0;
        for (const customer of customersResult.rows) {
            // Find the highest tier the customer qualifies for
            let matchedTierId = null;
            for (const tier of tiers) {
                if (customer.total_bookings >= tier.min_bookings && customer.total_spent >= tier.min_spent) {
                    matchedTierId = tier.id;
                    break; // First match is the highest tier (sorted desc)
                }
            }

            await client.query(
                'UPDATE customers SET loyalty_tier_id = $1, updated_at = NOW() WHERE id = $2',
                [matchedTierId, customer.id]
            );
            updated++;
        }

        await client.query('COMMIT');
        log.info(`Loyalty recalculated: ${updated} customers processed`);
        res.json({ success: true, updated });
    } catch (err) {
        await client.query('ROLLBACK');
        log.error('Recalculate loyalty error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// ─── DISCOUNT CODES ──────────────────────────────────────────────────────────

// GET /api/loyalty/discounts — Get all discount codes with usage stats
router.get('/discounts', requireLoyaltyRevenue, report, scoped, async (req,res) => {
    try {
        const result=await pool.query(`SELECT d.*,d.value::float8 AS value,COALESCE(public_code,d.code) AS code,
              d.valid_from::text, d.valid_until::text,
              COALESCE(old.n,0)+COALESCE(u.paid,0) AS usage_count, COALESCE(u.holds,0) AS holds,
              COALESCE(old.savings,0)+COALESCE(u.savings,0)/100 AS total_discount_given
            FROM discount_codes d
            LEFT JOIN (SELECT discount_code_id,count(*)::int AS n,sum(discount_amount) AS savings FROM discount_usage GROUP BY discount_code_id) old ON old.discount_code_id=d.id
            LEFT JOIN (SELECT rule_id,count(*) FILTER(WHERE state='paid')::int AS paid,
                count(*) FILTER(WHERE state='reserved')::int AS holds,
                sum(discount_minor) FILTER(WHERE state='paid') AS savings
              FROM promotion_uses WHERE ${promo.activeUses} GROUP BY rule_id) u ON u.rule_id=d.id
            WHERE d.business_context=$1 ORDER BY d.created_at DESC`,[req.promoContext]);
        res.json(result.rows);
    } catch(err) { replyError(res,err); }
});

// POST /api/loyalty/discounts — Create a new discount code
router.post('/discounts', requireLoyaltyRevenue, manage, scoped, validateRule, async (req,res) => {
    try {
        const { name,type,value,min_order,max_uses,valid_from,valid_until,category,per_customer }=req.body;
        const result=await pool.query(`INSERT INTO discount_codes (code,name,type,value,min_order,max_uses,valid_from,valid_until,category,
           per_customer,business_context,public_code,created_by,changed_by)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::text,$13::text) RETURNING *,value::float8 AS value,public_code AS code`,
           [req.storageCode,name.trim(),type,value,min_order || 0,max_uses,valid_from,valid_until,category,per_customer,req.promoContext,req.publicCode,actor(req)]);
        res.status(201).json(result.rows[0]);
    } catch(err) { replyError(res,err); }
});

// PUT /api/loyalty/discounts/:id — Update a discount code
router.put('/discounts/:id', requireLoyaltyRevenue, manage, scoped, validateRule, async (req, res) => {
    try {
        const { id } = req.params;
        const { code, name, type, value, min_order, max_uses, valid_from, valid_until, category, is_active } = req.body;

        const result = await pool.query(
            `UPDATE discount_codes SET
                code = $1, public_code=$16, changed_by=$17,
                per_customer=CASE WHEN $18::boolean THEN $19::int ELSE per_customer END,
                name = COALESCE($2, name),
                type = COALESCE($3, type),
                value = COALESCE($4, value),
                min_order = COALESCE($5, min_order),
                max_uses = CASE WHEN $6::boolean THEN $7 ELSE max_uses END,
                valid_from = CASE WHEN $8::boolean THEN $9::date ELSE valid_from END,
                valid_until = CASE WHEN $10::boolean THEN $11::date ELSE valid_until END,
                category = CASE WHEN $12::boolean THEN $13 ELSE category END,
                is_active = COALESCE($14, is_active),
                updated_at = NOW()
             WHERE id = $15 AND business_context=$20
               AND type = $21 AND value = $22
             RETURNING *, value::float8 AS value, public_code AS code`,
            [
                req.storageCode, name, type, value, min_order,
                hasOwnBodyField(req, 'max_uses'), max_uses,
                hasOwnBodyField(req, 'valid_from'), valid_from,
                hasOwnBodyField(req, 'valid_until'), valid_until,
                hasOwnBodyField(req, 'category'), category,
                is_active, id, req.publicCode, actor(req), hasOwnBodyField(req,'per_customer'), req.body.per_customer, req.promoContext,
                req.validatedDiscount.type, req.validatedDiscount.value
            ]
        );

        // A concurrent partial edit may have changed the type/value pair validated above.
        if (!result.rowCount) {
            return res.status(409).json({ error: 'Знижку вже змінено. Оновіть дані й повторіть спробу.' });
        }
        log.info(`Discount code updated: ${id}`);
        res.json(result.rows[0]);
    } catch (err) {
        log.error('Update discount error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/loyalty/discounts/:id — Soft delete (set is_active=false)
router.delete('/discounts/:id', requireLoyaltyRevenue, requireLoyaltyDelete, manage, scoped, async (req, res) => {
    try {
        const { id } = req.params;

        const result = await pool.query(
            `UPDATE discount_codes SET is_active = false, changed_by=$3, updated_at = NOW()
             WHERE id = $1 AND business_context=$2 RETURNING *`,
            [id,req.promoContext,actor(req)]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Промокод не знайдено' });
        }

        log.info(`Discount code deactivated: ${id}`);
        res.json({ success: true });
    } catch (err) {
        log.error('Delete discount error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/loyalty/discounts/validate — Validate a discount code for a booking
router.post('/discounts/validate', requireRevenueForExplicitFields('price'), apply, scoped, async (req,res) => {
    try {
        const {code,price,category,customerId}=req.body;
        if (!code || price==null) return res.status(400).json({valid:false,message:'Вкажіть код і вартість.'});
        validateQuoteAmount(price);
        const q=await promo.quoteBooking(pool,{code,category,customerId,originalPrice:price,businessContext:req.promoContext});
        res.json({valid:true,discount_amount:q.discountAmount,final_price:q.finalPrice,message:q.reason});
    } catch(err) {
        if (err.code === 'promo_amount') return res.status(400).json({ valid: false, message: err.message });
        if (err.code?.startsWith('promo_')) return res.json({valid:false,discount_amount:0,final_price:req.body.price,message:err.message});
        replyError(res,err);
    }
});

// GET /api/loyalty/proposals — Get all discount proposals with linked discount code info
router.get('/proposals', report, scoped, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT dp.*, COALESCE(dc.public_code,dc.code) AS discount_code, dc.type AS discount_type,
                    dc.value::float8 AS discount_value, dc.name AS discount_name
             FROM discount_proposals dp
             LEFT JOIN discount_codes dc ON dp.discount_code_id = dc.id AND dc.business_context=dp.business_context
             WHERE dp.business_context=$1 ORDER BY dp.created_at DESC`,[req.promoContext]
        );
        res.json(result.rows);
    } catch (err) {
        log.error('Get proposals error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/loyalty/proposals — Create a new proposal
router.post('/proposals', requireRevenueForExplicitFields('discount_code_id'), manage, scoped, validateProposal, async (req, res) => {
    try {
        const { title, description, discount_code_id, target_segment, start_date, end_date, banner_color } = req.body;

        if (!title) {
            return res.status(400).json({ error: 'Назва пропозиції обов\'язкова' });
        }

        const result = await pool.query(
            `INSERT INTO discount_proposals (title, description, discount_code_id, target_segment, start_date, end_date, banner_color,business_context)
             VALUES ($1, $2, $3, $4, $5, $6, $7,$8) RETURNING *`,
            [title, description || null, discount_code_id || null, target_segment || 'all', start_date || null, end_date || null, banner_color || '#10B981',req.promoContext]
        );

        log.info(`Proposal created: ${result.rows[0].id} — ${title}`);
        res.status(201).json(result.rows[0]);
    } catch (err) {
        log.error('Create proposal error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/loyalty/proposals/:id — Update a proposal
router.put('/proposals/:id', requireRevenueForExplicitFields('discount_code_id'), manage, scoped, validateProposal, async (req, res) => {
    try {
        const { id } = req.params;
        const { title, description, discount_code_id, target_segment, start_date, end_date, is_active, banner_color } = req.body;

        const existing = await pool.query('SELECT id FROM discount_proposals WHERE id = $1 AND business_context=$2', [id,req.promoContext]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Пропозицію не знайдено' });
        }

        const result = await pool.query(
            `UPDATE discount_proposals SET
                title = COALESCE($1, title),
                description = COALESCE($2, description),
                discount_code_id = CASE WHEN $3::boolean THEN $4 ELSE discount_code_id END,
                target_segment = COALESCE($5, target_segment),
                start_date = CASE WHEN $6::boolean THEN $7::date ELSE start_date END,
                end_date = CASE WHEN $8::boolean THEN $9::date ELSE end_date END,
                is_active = COALESCE($10, is_active),
                banner_color = COALESCE($11, banner_color)
             WHERE id = $12 AND business_context=$13 RETURNING *`,
            [
                title, description,
                hasOwnBodyField(req, 'discount_code_id'), discount_code_id,
                target_segment,
                hasOwnBodyField(req, 'start_date'), start_date,
                hasOwnBodyField(req, 'end_date'), end_date,
                is_active, banner_color, id,req.promoContext
            ]
        );

        log.info(`Proposal updated: ${id}`);
        res.json(result.rows[0]);
    } catch (err) {
        log.error('Update proposal error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/loyalty/proposals/:id — Delete a proposal
router.delete('/proposals/:id', manage, scoped, async (req, res) => {
    try {
        const { id } = req.params;

        const result = await pool.query(
            'DELETE FROM discount_proposals WHERE id = $1 AND business_context=$2 RETURNING *',
            [id,req.promoContext]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Пропозицію не знайдено' });
        }

        log.info(`Proposal deleted: ${id}`);
        res.json({ success: true });
    } catch (err) {
        log.error('Delete proposal error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;
