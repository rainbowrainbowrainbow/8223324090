/**
 * db/index.js — Database pool + initialization
 */
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const { createLogger } = require('../utils/logger');
const {
    isProductionLikeEnv,
    getDevSeedUser,
    getBootstrapCreator,
    legacyPasswordResetAllowed,
    openclawBootstrapUser
} = require('./userSeedPolicy');
const { PREPARING, READY, isPreparingHere, readInstallationProfile } = require('./cleanInstall');
const { setSeparateCopy } = require('../services/separateCopy');

const log = createLogger('DB');

const hostedPilot = process.env.FRONTLINE_PILOT_MODE === 'hosted';
const pilotDatabase = hostedPilot || process.env.FRONTLINE_PILOT_MODE === 'local';
const pilotTarget = hostedPilot ? require('../services/frontlinePilotTarget') : null;
const pool = new Pool({
    ...(hostedPilot ? pilotTarget.hostedPilotPgOptions(pilotTarget.resolvePilotTarget(process.env, { runtime: true }))
        : { connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false }),
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
});

pool.on('error', (err) => {
    log.error('Unexpected database pool error', err);
});

// Helper: execute query, ignore errors if column/table doesn't exist yet (will be created by migrations)
async function safeQuery(sql) {
    try {
        await pool.query(sql);
        return true;
    } catch (err) {
        // Ignore errors about missing columns/tables — they'll be created by migrations
        if (err.message.includes('does not exist') || err.message.includes('already exists')) {
            log.debug(`safeQuery ignored: ${err.message.slice(0, 120)}`);
            return false;
        }
        throw err;
    }
}

async function markSchemaMigration(version) {
    await pool.query(
        'INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
        [version]
    );
}

async function insertLoginUserIfMissing(user, sourceLabel) {
    const hash = await bcrypt.hash(user.password, 10);
    await pool.query(
        `INSERT INTO users (username, password_hash, role, name)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (username) DO NOTHING`,
        [user.username, hash, user.role, user.name]
    );
    log.info(`Login user ensured from ${sourceLabel}: ${user.username}`);
}

async function ensureInitialLoginUser() {
    const userCount = await pool.query('SELECT COUNT(*) FROM users');
    if (parseInt(userCount.rows[0].count, 10) !== 0) {
        return;
    }

    const bootstrapUser = getBootstrapCreator(process.env);
    if (bootstrapUser.enabled) {
        await insertLoginUserIfMissing(bootstrapUser, 'BOOTSTRAP_CREATOR_* env');
        return;
    }
    if (bootstrapUser.error) {
        log.error(`Bootstrap creator skipped: ${bootstrapUser.error}`);
    }

    const devSeedUser = getDevSeedUser(process.env);
    if (devSeedUser.enabled) {
        await insertLoginUserIfMissing(devSeedUser, 'ALLOW_DEV_USER_SEED');
        return;
    }
    if (devSeedUser.error) {
        log.error(`Dev user seed skipped: ${devSeedUser.error}`);
    }

    if (isProductionLikeEnv(process.env)) {
        log.error('No users found. Default credential seeding is blocked in production-like environments. Set explicit BOOTSTRAP_CREATOR_* env vars for first-user bootstrap.');
    } else {
        log.warn('No users found. Set BOOTSTRAP_CREATOR_* env vars or ALLOW_DEV_USER_SEED=true with DEV_SEED_ADMIN_PASSWORD for local bootstrap.');
    }
}

async function skipLegacyCredentialMigration(version, label) {
    if (legacyPasswordResetAllowed(process.env)) {
        log.warn(`${label} uses removed hardcoded credentials; explicit reset flag was ignored. Use authenticated user-management or an operator script instead.`);
    } else {
        log.warn(`${label} skipped. Hardcoded credential seed/reset logic is disabled.`);
    }
    await markSchemaMigration(version);
}

async function initDatabase() {
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS bookings (
                id VARCHAR(50) PRIMARY KEY,
                date VARCHAR(20) NOT NULL,
                time VARCHAR(10) NOT NULL,
                line_id VARCHAR(100) NOT NULL,
                program_id VARCHAR(50),
                program_code VARCHAR(20),
                label VARCHAR(100),
                program_name VARCHAR(100),
                category VARCHAR(50),
                duration INTEGER,
                price INTEGER,
                hosts INTEGER,
                second_animator VARCHAR(100),
                pinata_filler VARCHAR(50),
                room VARCHAR(100),
                notes TEXT,
                created_by VARCHAR(50),
                created_at TIMESTAMP DEFAULT NOW(),
                linked_to VARCHAR(50)
            )
        `);
        await safeQuery(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS payment_method VARCHAR(30)`);

        await safeQuery(`
            CREATE TABLE IF NOT EXISTS settings (
                key VARCHAR(100) PRIMARY KEY,
                value TEXT
            )
        `);

        // A copy prepared by scripts/prepare-clean-install.js must not be refilled
        // with the first business's catalog, staff and rules. Other databases have no profile.
        const installationProfile = await readInstallationProfile(pool);
        const preparingCleanInstall = isPreparingHere();
        if (installationProfile === PREPARING && !preparingCleanInstall) {
            throw new Error('Clean copy preparation did not finish. Create a new empty database and run it again.');
        }
        const cleanInstall = installationProfile !== null && !preparingCleanInstall;
        setSeparateCopy(installationProfile === READY);

        await safeQuery(`
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                username VARCHAR(50) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                role VARCHAR(50) NOT NULL DEFAULT 'admin',
                name VARCHAR(100) NOT NULL,
                is_active BOOLEAN DEFAULT TRUE,
                created_at TIMESTAMP DEFAULT NOW()
            )
        `);
        // v12.3: schema_migrations table
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version VARCHAR(255) PRIMARY KEY,
                applied_at TIMESTAMP DEFAULT NOW()
            )
        `);

        if (!preparingCleanInstall) await ensureInitialLoginUser();

        // v12.5 legacy default-user reset is intentionally disabled.
        const resetVersion = '007_upsert_users_v12_5';
        const resetCheck = await pool.query(
            'SELECT 1 FROM schema_migrations WHERE version = $1', [resetVersion]
        );
        if (resetCheck.rows.length === 0) {
            await skipLegacyCredentialMigration(resetVersion, 'Users upsert v12.5');
        } else {
            log.info('Users upsert v12.5 already applied, skipping');
        }

        // Legacy Anna/Artem seed is intentionally disabled.
        const newUsersVersion = '008_add_anna_artem';
        const newUsersCheck = await pool.query(
            'SELECT 1 FROM schema_migrations WHERE version = $1', [newUsersVersion]
        );
        if (newUsersCheck.rows.length === 0) {
            await skipLegacyCredentialMigration(newUsersVersion, 'Anna/Artem seed');
        }

        // v7.0: Products catalog table
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS products (
                id VARCHAR(50) PRIMARY KEY,
                business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
                code VARCHAR(20) NOT NULL,
                label VARCHAR(100) NOT NULL,
                name VARCHAR(200) NOT NULL,
                icon VARCHAR(10),
                category VARCHAR(50) NOT NULL,
                duration INTEGER NOT NULL,
                price INTEGER NOT NULL DEFAULT 0,
                hosts INTEGER NOT NULL DEFAULT 1,
                age_range VARCHAR(30),
                kids_capacity VARCHAR(30),
                description TEXT,
                domain VARCHAR(30) DEFAULT 'program',
                kitchen_type VARCHAR(30),
                short_description TEXT,
                promo_description TEXT,
                ingredients TEXT,
                tech_card TEXT,
                cake_decoration TEXT,
                menu_section VARCHAR(120),
                serving_unit VARCHAR(60),
                weight_value VARCHAR(120),
                price_variant_note TEXT,
                availability_status VARCHAR(30) DEFAULT 'active',
                is_per_child BOOLEAN DEFAULT FALSE,
                has_filler BOOLEAN DEFAULT FALSE,
                is_custom BOOLEAN DEFAULT FALSE,
                is_active BOOLEAN DEFAULT TRUE,
                sort_order INTEGER DEFAULT 0,
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW(),
                updated_by VARCHAR(50)
            )
        `);

        // v7.0: Seed products from PROGRAMS if table is empty
        const productCount = await pool.query('SELECT COUNT(*) FROM products');
        if (!cleanInstall && parseInt(productCount.rows[0].count) === 0) {
            await seedProducts();
            log.info('Products catalog seeded (40 products)');
        }

        // v7.5/v10 compatibility: legacy migrations before the current
        // ownership baseline read these task columns before later migrations run.
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS tasks (
                id SERIAL PRIMARY KEY,
                title VARCHAR(200) NOT NULL,
                description TEXT,
                date VARCHAR(20),
                status VARCHAR(20) DEFAULT 'todo',
                priority VARCHAR(20) DEFAULT 'normal',
                assigned_to VARCHAR(50),
                created_by VARCHAR(50),
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW(),
                completed_at TIMESTAMP
            )
        `);
        await safeQuery(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deadline TIMESTAMP`);
        await safeQuery(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS dependency_ids INTEGER[] DEFAULT '{}'`);
        await safeQuery(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_type VARCHAR(30) DEFAULT 'manual'`);
        await safeQuery(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_id VARCHAR(50)`);

        // v7.10: Staff schedule
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS staff (
                id SERIAL PRIMARY KEY,
                name VARCHAR(100) NOT NULL,
                department VARCHAR(50) NOT NULL,
                position VARCHAR(100) NOT NULL,
                phone VARCHAR(30),
                hire_date VARCHAR(20),
                is_active BOOLEAN DEFAULT TRUE,
                color VARCHAR(20),
                created_at TIMESTAMP DEFAULT NOW()
            )
        `);
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS staff_schedule (
                id SERIAL PRIMARY KEY,
                staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
                date VARCHAR(20) NOT NULL,
                shift_start VARCHAR(10),
                shift_end VARCHAR(10),
                status VARCHAR(20) DEFAULT 'working',
                note TEXT,
                UNIQUE(staff_id, date)
            )
        `);
        // v7.10.1: Telegram username for staff notifications
        await safeQuery(`ALTER TABLE staff ADD COLUMN IF NOT EXISTS telegram_username VARCHAR(100)`);

        // Seed staff if table is empty
        const staffCount = await pool.query('SELECT COUNT(*) FROM staff');
        if (!pilotDatabase && !cleanInstall && parseInt(staffCount.rows[0].count) === 0) {
            await seedStaff();
            log.info('Staff seeded (30 employees)');
        }

        // v8.3: Booking automation rules
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS automation_rules (
                id SERIAL PRIMARY KEY,
                name VARCHAR(200) NOT NULL,
                trigger_type VARCHAR(30) NOT NULL DEFAULT 'booking_create',
                trigger_condition JSONB NOT NULL,
                actions JSONB NOT NULL,
                days_before INTEGER DEFAULT 0,
                is_active BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT NOW()
            )
        `);

        // Seed default automation rules if empty
        const rulesCount = await pool.query('SELECT COUNT(*) FROM automation_rules');
        if (!cleanInstall && parseInt(rulesCount.rows[0].count) === 0) {
            await pool.query(
                `INSERT INTO automation_rules (name, trigger_type, trigger_condition, actions, days_before) VALUES
                ($1, 'booking_create', $2, $3, 3),
                ($4, 'booking_create', $5, $6, 5),
                ($7, 'booking_confirm', $8, $9, 5)`,
                [
                    'Замовлення друку піньяти',
                    JSON.stringify({ product_ids: ['pinata', 'pinata_custom'] }),
                    JSON.stringify([
                        { type: 'create_task', title: '🪅 Замовити друк піньяти №{pinataFiller} на {date}', priority: 'high', category: 'purchase' },
                        { type: 'telegram_group', template: '🪅 <b>Замовлення піньяти</b>\n\n📋 Друк: №{pinataFiller}\n📅 Дата: {date} о {time}\n🏠 Кімната: {room}\n👤 Створив: {createdBy}\n\nПотрібно замовити друк!' }
                    ]),
                    'МК Футболки — уточнити розміри',
                    JSON.stringify({ product_ids: ['mk_tshirt'] }),
                    JSON.stringify([
                        { type: 'create_task', title: '📏 Уточнити розміри футболок у клієнта ({groupName}) на {date}', priority: 'high', category: 'admin' },
                        { type: 'telegram_group', template: '👕 <b>МК Футболки — нове бронювання</b>\n\n📅 Дата: {date} о {time}\n👶 Дітей: {kidsCount}\n🏠 Кімната: {room}\n👥 Група: {groupName}\n\n📏 Потрібно уточнити розміри футболок!' }
                    ]),
                    'МК Футболки — замовити у підрядника',
                    JSON.stringify({ product_ids: ['mk_tshirt'] }),
                    JSON.stringify([
                        { type: 'create_task', title: '👕 Замовити {kidsCount} футболок ({tshirtSizes}) на {date}', priority: 'high', category: 'purchase' },
                        { type: 'telegram_group', template: '👕 <b>Замовлення футболок</b>\n\n📅 Дата: {date} о {time}\n👶 Дітей: {kidsCount}\n👕 Розміри: {tshirtSizes}\n🏠 Кімната: {room}\n👥 Група: {groupName}\n\n✅ Підтверджено — замовити у підрядника!' }
                    ])
                ]
            );
            log.info('Automation rules seeded (3 rules)');
        }

        // v8.4/v15.1 compatibility: migration 018 indexes certificates.customer_id
        // before any later ownership migration can add it.
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS certificates (
                id SERIAL PRIMARY KEY,
                cert_code VARCHAR(20) UNIQUE NOT NULL,
                display_mode VARCHAR(10) NOT NULL DEFAULT 'fio',
                display_value VARCHAR(200) NOT NULL,
                type_text VARCHAR(200) NOT NULL DEFAULT 'на одноразовий вхід',
                issued_at TIMESTAMP NOT NULL DEFAULT NOW(),
                valid_until DATE NOT NULL,
                issued_by_user_id INTEGER,
                issued_by_name VARCHAR(100),
                status VARCHAR(20) DEFAULT 'active',
                used_at TIMESTAMP,
                invalidated_at TIMESTAMP,
                invalid_reason TEXT,
                notes TEXT,
                telegram_alert_sent BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW()
            )
        `);
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS customers (
                id SERIAL PRIMARY KEY,
                name VARCHAR(200) NOT NULL,
                phone VARCHAR(30),
                instagram VARCHAR(100),
                child_name VARCHAR(200),
                child_birthday DATE,
                source VARCHAR(50),
                notes TEXT,
                total_bookings INTEGER DEFAULT 0,
                total_spent INTEGER DEFAULT 0,
                first_visit DATE,
                last_visit DATE,
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW()
            )
        `);
        await safeQuery(`ALTER TABLE certificates ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id)`);

        // v12.6: Contractors table
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS contractors (
                id SERIAL PRIMARY KEY,
                name VARCHAR(200) NOT NULL,
                specialty JSONB DEFAULT '[]',
                telegram_chat_id BIGINT,
                telegram_username VARCHAR(100),
                invite_token VARCHAR(50) UNIQUE,
                phone VARCHAR(30),
                notes TEXT,
                is_active BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT NOW()
            )
        `);

        // v12.6: Seed test contractor (Женя / Євгенія)
        const contractorSeedVersion = '008_seed_contractor_zhenya';
        const contractorSeedCheck = await pool.query(
            'SELECT 1 FROM schema_migrations WHERE version = $1', [contractorSeedVersion]
        );
        if (!pilotDatabase && !cleanInstall && contractorSeedCheck.rows.length === 0) {
            const crypto = require('crypto');
            const inviteToken = 'ctr_' + crypto.randomBytes(8).toString('hex');
            await pool.query(
                `INSERT INTO contractors (name, specialty, telegram_chat_id, telegram_username, invite_token, phone, notes)
                 VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
                ['Євгенія', JSON.stringify(['pinata_print', 'print']), 622480549, 'armonia_del_mundo', inviteToken, null, 'Друк картинок на піньяти']
            );
            await pool.query(
                'INSERT INTO schema_migrations (version) VALUES ($1)', [contractorSeedVersion]
            );
            log.info('Test contractor seeded: Євгенія (@armonia_del_mundo)');
        }

        // v12.6: OpenClaw API user is now opt-in via OPENCLAW_BOOTSTRAP_PASSWORD.
        const openclawSeedVersion = '009_seed_user_openclaw';
        const openclawSeedCheck = await pool.query(
            'SELECT 1 FROM schema_migrations WHERE version = $1', [openclawSeedVersion]
        );
        if (openclawSeedCheck.rows.length === 0) {
            const openclawUser = openclawBootstrapUser(process.env);
            if (openclawUser.enabled) {
                await insertLoginUserIfMissing(openclawUser, 'OPENCLAW_BOOTSTRAP_PASSWORD');
                log.info('OpenClaw user ensured without password reset');
            } else if (openclawUser.error) {
                log.error(`OpenClaw bootstrap skipped: ${openclawUser.error}`);
            } else {
                log.warn('OpenClaw user seed skipped. Set OPENCLAW_BOOTSTRAP_PASSWORD explicitly if this integration needs JWT login.');
            }
            await markSchemaMigration(openclawSeedVersion);
        }

        // v16.0: Finance module — categories
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS finance_categories (
                id SERIAL PRIMARY KEY,
                name VARCHAR(100) NOT NULL,
                type VARCHAR(10) NOT NULL,
                icon VARCHAR(10),
                color VARCHAR(20),
                is_system BOOLEAN DEFAULT FALSE,
                is_active BOOLEAN DEFAULT TRUE,
                sort_order INTEGER DEFAULT 0,
                created_at TIMESTAMP DEFAULT NOW()
            )
        `);

        // v16 compatibility: finance_transactions was historically startup-owned;
        // early finance/payroll migrations reference it before the Task 22 baseline.
        await safeQuery(`
            CREATE TABLE IF NOT EXISTS finance_transactions (
                id SERIAL PRIMARY KEY,
                type VARCHAR(10) NOT NULL,
                category_id INTEGER REFERENCES finance_categories(id),
                amount INTEGER NOT NULL,
                description TEXT,
                date VARCHAR(20) NOT NULL,
                payment_method VARCHAR(30),
                booking_id VARCHAR(50),
                staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
                certificate_id INTEGER REFERENCES certificates(id) ON DELETE SET NULL,
                created_by VARCHAR(50),
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW()
            )
        `);

        // v16.0: Seed finance categories if empty
        const finCatCount = await pool.query('SELECT COUNT(*) FROM finance_categories');
        if (parseInt(finCatCount.rows[0].count) === 0) {
            await pool.query(
                `INSERT INTO finance_categories (name, type, icon, color, is_system, sort_order) VALUES
                ('Бронювання', 'income', '🎪', '#10B981', true, 1),
                ('Сертифікати', 'income', '🎫', '#6366F1', true, 2),
                ('Кафе', 'income', '☕', '#F59E0B', false, 3),
                ('Майстер-класи', 'income', '🎨', '#EC4899', false, 4),
                ('Інший дохід', 'income', '💰', '#8B5CF6', false, 5),
                ('Зарплата', 'expense', '👤', '#EF4444', true, 1),
                ('Оренда', 'expense', '🏢', '#F97316', false, 2),
                ('Закупки', 'expense', '🛒', '#14B8A6', false, 3),
                ('Реклама', 'expense', '📢', '#3B82F6', false, 4),
                ('Комунальні', 'expense', '💡', '#A855F7', false, 5),
                ('Обслуговування', 'expense', '🔧', '#64748B', false, 6),
                ('Інші витрати', 'expense', '📋', '#78716C', false, 7)`
            );
            log.info('Finance categories seeded (12 categories)');
        }

        log.info('Database initialized');
}

async function generateBookingNumber(client) {
    const db = client || pool;
    const year = new Date().getFullYear();
    for (;;) {
        const result = await db.query(
            `INSERT INTO booking_counter (year, counter) VALUES ($1, 1)
             ON CONFLICT (year) DO UPDATE SET counter = booking_counter.counter + 1
             RETURNING counter`,
            [year]
        );
        const id = `BK-${year}-${String(result.rows[0].counter).padStart(4, '0')}`;
        // A number that was once given past the counter is stepped over: otherwise it would refuse every next booking.
        const taken = await db.query('SELECT 1 FROM bookings WHERE id = $1', [id]);
        if (!taken.rows?.length) return id;
    }
}

async function generateCertCode(client, prefix = 'CERT') {
    const db = client || pool;
    const year = new Date().getFullYear();
    // Generate random 5-digit code (10000-99999) — non-sequential for security
    for (let attempt = 0; attempt < 20; attempt++) {
        const num = 10000 + Math.floor(Math.random() * 90000);
        const code = `${prefix}-${year}-${num}`;
        const exists = await db.query('SELECT 1 FROM certificates WHERE cert_code = $1', [code]);
        if (exists.rows.length === 0) return code;
    }
    // Fallback: sequential counter if all random attempts collide (very unlikely)
    const result = await db.query(
        `INSERT INTO certificate_counter (year, counter) VALUES ($1, 1)
         ON CONFLICT (year) DO UPDATE SET counter = certificate_counter.counter + 1
         RETURNING counter`,
        [year]
    );
    const suffix = String(result.rows[0].counter).padStart(5, '0');
    if (prefix === 'CAR' && suffix.length > 5) {
        throw new Error('No five-digit batch certificate code available');
    }
    return `${prefix}-${year}-${suffix}`;
}

// v7.0: Seed products catalog from hardcoded PROGRAMS data
async function seedProducts() {
    const timelineCodes = {
        kv1: '1', kv4: '4', kv5: '5', kv6: '6', kv7: '7', kv8: '8', kv9: '9', kv10: '10', kv11: '11',
        anim60: '60', anim120: '120', bubble: 'Бул', neon_bubble: 'Нео', paper: 'Пап', dry_ice: 'Лід', football: 'Фут', mafia: 'Маф',
        photo60: '60', photo_magnets: 'Маг', photo_magnet_extra: 'ДМ', video: 'Від',
        mk_candy: 'ЦУК', mk_thermomosaic: 'ТЕР', mk_slime: 'СЛМ', mk_tshirt: 'РФУ', mk_cookie: 'РПР', mk_ecobag: 'РЕС',
        mk_pizza_classic: 'КПЦ', mk_pizza_custom: 'КП+', mk_cakepops: 'КЕЙ', mk_cupcake: 'КАП', mk_soap: 'МИЛ',
        pinata: 'STD', pinata_custom: 'PRO', custom: 'ІН'
    };
    const timelineColumnResult = await pool.query(`
        SELECT EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'products'
              AND column_name = 'timeline_code'
        ) AS exists
    `);
    const hasTimelineCodeColumn = timelineColumnResult.rows[0]?.exists === true;
    const products = [
        // Квести
        { id: 'kv1', code: 'КВ1', label: 'КВ1(60)', name: 'Легендарний тренд', icon: '🎭', category: 'quest', duration: 60, price: 2200, hosts: 1, age_range: '5-10р', kids_capacity: '4-10', is_per_child: false, has_filler: false, is_custom: false, sort_order: 1 },
        { id: 'kv4', code: 'КВ4', label: 'КВ4(60)', name: 'Шпигунська історія', icon: '🕵️', category: 'quest', duration: 60, price: 2800, hosts: 2, age_range: '5-12р', kids_capacity: '4-10', is_per_child: false, has_filler: false, is_custom: false, sort_order: 2 },
        { id: 'kv5', code: 'КВ5', label: 'КВ5(60)', name: 'Щенячий патруль', icon: '🐕', category: 'quest', duration: 60, price: 2700, hosts: 2, age_range: '3-7р', kids_capacity: '3-10', is_per_child: false, has_filler: false, is_custom: false, sort_order: 3 },
        { id: 'kv6', code: 'КВ6', label: 'КВ6(90)', name: 'Лісова Академія', icon: '🌲', category: 'quest', duration: 90, price: 2100, hosts: 1, age_range: '4-10р', kids_capacity: '4-10', is_per_child: false, has_filler: false, is_custom: false, sort_order: 4 },
        { id: 'kv7', code: 'КВ7', label: 'КВ7(60)', name: 'Гра в Кальмара', icon: '🦑', category: 'quest', duration: 60, price: 3300, hosts: 2, age_range: '5-12р', kids_capacity: '5-16', is_per_child: false, has_filler: false, is_custom: false, sort_order: 5 },
        { id: 'kv8', code: 'КВ8', label: 'КВ8(60)', name: 'MineCraft 2', icon: '⛏️', category: 'quest', duration: 60, price: 2900, hosts: 2, age_range: '6-12р', kids_capacity: '5-10', is_per_child: false, has_filler: false, is_custom: false, sort_order: 6 },
        { id: 'kv9', code: 'КВ9', label: 'КВ9(60)', name: 'Ліга Світла', icon: '🦇', category: 'quest', duration: 60, price: 2500, hosts: 2, age_range: '4-10р', kids_capacity: '3-10', is_per_child: false, has_filler: false, is_custom: false, sort_order: 7 },
        { id: 'kv10', code: 'КВ10', label: 'КВ10(60)', name: 'Бібліотека Чарів', icon: '📚', category: 'quest', duration: 60, price: 3000, hosts: 2, age_range: '5-16р', kids_capacity: '3-10', is_per_child: false, has_filler: false, is_custom: false, sort_order: 8 },
        { id: 'kv11', code: 'КВ11', label: 'КВ11(60)', name: 'Секретна скарбів', icon: '💎', category: 'quest', duration: 60, price: 2500, hosts: 2, age_range: '5-12р', kids_capacity: '4-10', is_per_child: false, has_filler: false, is_custom: false, sort_order: 9 },
        // Анімація
        { id: 'anim60', code: 'АН', label: 'АН(60)', name: 'Анімація 60хв', icon: '🎪', category: 'animation', duration: 60, price: 1500, hosts: 1, age_range: '3-9р', kids_capacity: '2-8', is_per_child: false, has_filler: false, is_custom: false, sort_order: 1 },
        { id: 'anim120', code: 'АН', label: 'АН(120)', name: 'Анімація 120хв', icon: '🎠', category: 'animation', duration: 120, price: 2500, hosts: 1, age_range: '3-9р', kids_capacity: '2-8', is_per_child: false, has_filler: false, is_custom: false, sort_order: 2 },
        // Шоу
        { id: 'bubble', code: 'Бульб', label: 'Бульб(30)', name: 'Бульбашкове шоу', icon: '🔵', category: 'show', duration: 30, price: 2400, hosts: 1, age_range: '2-6р', kids_capacity: '2-16', is_per_child: false, has_filler: false, is_custom: false, sort_order: 1 },
        { id: 'neon_bubble', code: 'Неон', label: 'Неон(30)', name: 'Шоу неон-бульбашок', icon: '✨', category: 'show', duration: 30, price: 2700, hosts: 1, age_range: '2-8р', kids_capacity: '2-16', is_per_child: false, has_filler: false, is_custom: false, sort_order: 2 },
        { id: 'paper', code: 'Папір', label: 'Папір(30)', name: 'Паперове Неон-шоу', icon: '📄', category: 'show', duration: 30, price: 2900, hosts: 2, age_range: '4-12р', kids_capacity: '4-14', is_per_child: false, has_filler: false, is_custom: false, sort_order: 3 },
        { id: 'dry_ice', code: 'Лід', label: 'Лід(40)', name: 'Шоу з сухим льодом', icon: '❄️', category: 'show', duration: 40, price: 4400, hosts: 1, age_range: '4-10р', kids_capacity: '2-16', is_per_child: false, has_filler: false, is_custom: false, sort_order: 4 },
        { id: 'football', code: 'Футб', label: 'Футб(90)', name: 'Футбольне шоу', icon: '⚽', category: 'show', duration: 90, price: 3800, hosts: 1, age_range: '5-12р', kids_capacity: '2-16', is_per_child: false, has_filler: false, is_custom: false, sort_order: 5 },
        { id: 'mafia', code: 'Мафія', label: 'Мафія(90)', name: 'Мафія', icon: '🎩', category: 'show', duration: 90, price: 2700, hosts: 1, age_range: '4-10р', kids_capacity: '2-16', is_per_child: false, has_filler: false, is_custom: false, sort_order: 6 },
        // Фото
        { id: 'photo60', code: 'Фото', label: 'Фото(60)', name: 'Фотосесія 60хв', icon: '📸', category: 'photo', duration: 60, price: 1600, hosts: 1, age_range: null, kids_capacity: null, is_per_child: false, has_filler: false, is_custom: false, sort_order: 1 },
        { id: 'photo_magnets', code: 'Фото+', label: 'Фото+(60)', name: 'Фотосесія + магніти', icon: '📸🧲', category: 'photo', duration: 60, price: 2600, hosts: 1, age_range: null, kids_capacity: null, is_per_child: false, has_filler: false, is_custom: false, sort_order: 2 },
        { id: 'photo_magnet_extra', code: 'Магн', label: 'Магн', name: 'Додатковий магніт', icon: '🧲', category: 'photo', duration: 0, price: 290, hosts: 0, age_range: null, kids_capacity: null, is_per_child: true, has_filler: false, is_custom: false, sort_order: 3 },
        { id: 'video', code: 'Відео', label: 'Відео', name: 'Аніматорська відеозйомка', icon: '🎥', category: 'photo', duration: 0, price: 6000, hosts: 0, age_range: null, kids_capacity: null, is_per_child: false, has_filler: false, is_custom: false, sort_order: 4 },
        // Майстер-класи
        { id: 'mk_candy', code: 'МК', label: 'Цукерки(90)', name: 'МК Цукерки', icon: '🍬', category: 'masterclass', duration: 90, price: 370, hosts: 1, age_range: 'від 7р', kids_capacity: '5-25', is_per_child: true, has_filler: false, is_custom: false, sort_order: 1 },
        { id: 'mk_thermomosaic', code: 'МК', label: 'Термо(45)', name: 'МК Термомозаїка', icon: '🔲', category: 'masterclass', duration: 45, price: 390, hosts: 1, age_range: 'від 5р', kids_capacity: '5-50', is_per_child: true, has_filler: false, is_custom: false, sort_order: 2 },
        { id: 'mk_slime', code: 'МК', label: 'Слайм(45)', name: 'МК Слайми', icon: '🧪', category: 'masterclass', duration: 45, price: 390, hosts: 1, age_range: 'від 4р', kids_capacity: '5-50', is_per_child: true, has_filler: false, is_custom: false, sort_order: 3 },
        { id: 'mk_tshirt', code: 'МК', label: 'Футб(90)', name: 'МК Розпис футболок', icon: '👕', category: 'masterclass', duration: 90, price: 450, hosts: 1, age_range: 'від 6р', kids_capacity: '5-25', is_per_child: true, has_filler: false, is_custom: false, sort_order: 4 },
        { id: 'mk_cookie', code: 'МК', label: 'Прян(60)', name: 'МК Розпис пряників', icon: '🍪', category: 'masterclass', duration: 60, price: 300, hosts: 1, age_range: 'від 5р', kids_capacity: '5-50', is_per_child: true, has_filler: false, is_custom: false, sort_order: 5 },
        { id: 'mk_ecobag', code: 'МК', label: 'Сумки(75)', name: 'МК Розпис еко-сумок', icon: '👜', category: 'masterclass', duration: 75, price: 390, hosts: 1, age_range: 'від 4р', kids_capacity: '5-50', is_per_child: true, has_filler: false, is_custom: false, sort_order: 6 },
        { id: 'mk_pizza_classic', code: 'МК', label: 'Піца(45)', name: 'МК Класична піца', icon: '🍕', category: 'masterclass', duration: 45, price: 290, hosts: 1, age_range: 'від 4р', kids_capacity: '5-20', is_per_child: true, has_filler: false, is_custom: false, sort_order: 7 },
        { id: 'mk_pizza_custom', code: 'МК', label: 'ПіцаК(45)', name: 'МК Кастомна піца', icon: '🍕‍🔥', category: 'masterclass', duration: 45, price: 430, hosts: 1, age_range: 'від 4р', kids_capacity: '5-29', is_per_child: true, has_filler: false, is_custom: false, sort_order: 8 },
        { id: 'mk_cakepops', code: 'МК', label: 'Кейки(90)', name: 'МК Кейк-попси', icon: '🍡', category: 'masterclass', duration: 90, price: 330, hosts: 1, age_range: 'від 6р', kids_capacity: '5-50', is_per_child: true, has_filler: false, is_custom: false, sort_order: 9 },
        { id: 'mk_cupcake', code: 'МК', label: 'Капк(120)', name: 'МК Капкейки', icon: '🧁', category: 'masterclass', duration: 120, price: 450, hosts: 1, age_range: 'від 4р', kids_capacity: '5-20', is_per_child: true, has_filler: false, is_custom: false, sort_order: 10 },
        { id: 'mk_soap', code: 'МК', label: 'Мило(90)', name: 'МК Миловаріння', icon: '🧼', category: 'masterclass', duration: 90, price: 450, hosts: 1, age_range: 'від 6р', kids_capacity: '5-20', is_per_child: true, has_filler: false, is_custom: false, sort_order: 11 },
        // Піньяти
        { id: 'pinata', code: 'Пін', label: 'Пін(15)', name: 'Піньята', icon: '🪅', category: 'pinata', duration: 15, price: 700, hosts: 1, age_range: '2-99р', kids_capacity: 'до 15', is_per_child: false, has_filler: true, is_custom: false, sort_order: 1 },
        { id: 'pinata_custom', code: 'ПінН', label: 'ПінН(15)', name: 'Піньята PRO', icon: '🪅⭐', category: 'pinata', duration: 15, price: 1000, hosts: 1, age_range: '2-99р', kids_capacity: 'до 15', is_per_child: false, has_filler: true, is_custom: false, sort_order: 2 },
        // Кастом
        { id: 'custom', code: 'Інше', label: 'Інше', name: 'Інше (вкажіть)', icon: '✏️', category: 'custom', duration: 30, price: 0, hosts: 1, age_range: null, kids_capacity: null, is_per_child: false, has_filler: false, is_custom: true, sort_order: 1 }
    ];

    for (const p of products) {
        if (hasTimelineCodeColumn) {
            await pool.query(
                `INSERT INTO products (id, code, timeline_code, label, name, icon, category, duration, price, hosts, age_range, kids_capacity, is_per_child, has_filler, is_custom, sort_order, updated_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'system')
                 ON CONFLICT (id) DO NOTHING`,
                [p.id, p.code, timelineCodes[p.id], p.label, p.name, p.icon, p.category, p.duration, p.price, p.hosts, p.age_range, p.kids_capacity, p.is_per_child, p.has_filler, p.is_custom, p.sort_order]
            );
            continue;
        }
        await pool.query(
            `INSERT INTO products (id, code, label, name, icon, category, duration, price, hosts, age_range, kids_capacity, is_per_child, has_filler, is_custom, sort_order, updated_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'system')
             ON CONFLICT (id) DO NOTHING`,
            [p.id, p.code, p.label, p.name, p.icon, p.category, p.duration, p.price, p.hosts, p.age_range, p.kids_capacity, p.is_per_child, p.has_filler, p.is_custom, p.sort_order]
        );
    }
}

// v7.10: Seed staff with 30 employees across departments
async function seedStaff() {
    const staff = [
        // Аніматори (10)
        // LLM HINT: telegram_username is used for @-mentions when schedule changes are sent to the group chat
        { name: 'Валерія', department: 'animators', position: 'Аніматор', phone: '+380501234501', hire_date: '2023-03-15', color: '#10B981', telegram_username: 'keralunay' },
        { name: 'Кріс', department: 'animators', position: 'Аніматор МК', phone: '+380501234502', hire_date: '2023-06-01', color: '#34D399', telegram_username: 'chaoticstrange' },
        { name: 'Армонія', department: 'animators', position: 'Аніматор', phone: '+380501234503', hire_date: '2023-07-10', color: '#6EE7B7', telegram_username: 'armonia_del_mundo' },
        { name: 'Анна', department: 'animators', position: 'Аніматор', phone: '+380501234504', hire_date: '2023-09-01', color: '#A7F3D0', telegram_username: 'SSPYahok' },
        { name: 'Марина Ткаченко', department: 'animators', position: 'Аніматор', phone: '+380501234505', hire_date: '2024-01-15', color: '#059669' },
        { name: 'Артем Лисенко', department: 'animators', position: 'Аніматор', phone: '+380501234506', hire_date: '2024-02-20', color: '#047857' },
        { name: 'Софія Кравченко', department: 'animators', position: 'Аніматор', phone: '+380501234507', hire_date: '2024-04-01', color: '#065F46' },
        { name: 'Микола Петренко', department: 'animators', position: 'Аніматор-фотограф', phone: '+380501234508', hire_date: '2024-05-15', color: '#064E3B' },
        { name: 'Катерина Іваненко', department: 'animators', position: 'Аніматор', phone: '+380501234509', hire_date: '2024-08-01', color: '#0D9488' },
        { name: 'Денис Сидоренко', department: 'animators', position: 'Стажер-аніматор', phone: '+380501234510', hire_date: '2025-01-10', color: '#14B8A6' },
        // Адміністрація (5)
        { name: 'Наталія Григоренко', department: 'admin', position: 'Директор', phone: '+380501234511', hire_date: '2022-01-10', color: '#6366F1' },
        { name: 'Сергій Романенко', department: 'admin', position: 'Заступник директора', phone: '+380501234512', hire_date: '2022-03-01', color: '#818CF8' },
        { name: 'Олена Василенко', department: 'admin', position: 'Адміністратор', phone: '+380501234513', hire_date: '2023-02-15', color: '#A5B4FC' },
        { name: 'Ірина Козаченко', department: 'admin', position: 'Адміністратор', phone: '+380501234514', hire_date: '2023-11-01', color: '#C7D2FE' },
        { name: 'Тетяна Мороз', department: 'admin', position: 'Бухгалтер', phone: '+380501234515', hire_date: '2022-06-01', color: '#4F46E5' },
        // Кафе (6)
        { name: 'Анна Савченко', department: 'cafe', position: 'Шеф-кухар', phone: '+380501234516', hire_date: '2022-08-01', color: '#F59E0B' },
        { name: 'Вікторія Поліщук', department: 'cafe', position: 'Кухар', phone: '+380501234517', hire_date: '2023-04-10', color: '#FBBF24' },
        { name: 'Юлія Левченко', department: 'cafe', position: 'Кухар', phone: '+380501234518', hire_date: '2024-01-20', color: '#FCD34D' },
        { name: 'Максим Бойко', department: 'cafe', position: 'Бариста', phone: '+380501234519', hire_date: '2024-03-01', color: '#FDE68A' },
        { name: 'Оксана Руденко', department: 'cafe', position: 'Офіціант', phone: '+380501234520', hire_date: '2024-06-15', color: '#D97706' },
        { name: 'Андрій Клименко', department: 'cafe', position: 'Офіціант', phone: '+380501234521', hire_date: '2025-02-01', color: '#B45309' },
        // Технічний відділ (4)
        { name: 'Павло Марченко', department: 'tech', position: 'Головний технік', phone: '+380501234522', hire_date: '2022-05-01', color: '#EF4444' },
        { name: 'Володимир Гончар', department: 'tech', position: 'Технік', phone: '+380501234523', hire_date: '2023-08-15', color: '#F87171' },
        { name: 'Ігор Тимченко', department: 'tech', position: 'Звукорежисер', phone: '+380501234524', hire_date: '2024-02-01', color: '#FCA5A5' },
        { name: 'Роман Кузьменко', department: 'tech', position: 'Освітлювач', phone: '+380501234525', hire_date: '2024-09-01', color: '#DC2626' },
        // Прибирання (3)
        { name: 'Людмила Захарченко', department: 'cleaning', position: 'Старша прибиральниця', phone: '+380501234526', hire_date: '2022-04-01', color: '#8B5CF6' },
        { name: 'Світлана Пономаренко', department: 'cleaning', position: 'Прибиральниця', phone: '+380501234527', hire_date: '2023-10-01', color: '#A78BFA' },
        { name: 'Галина Коваль', department: 'cleaning', position: 'Прибиральниця', phone: '+380501234528', hire_date: '2024-07-01', color: '#C4B5FD' },
        // Охорона (2)
        { name: 'Олександр Ященко', department: 'security', position: 'Охоронець', phone: '+380501234529', hire_date: '2022-02-01', color: '#64748B' },
        { name: 'Дмитро Федоренко', department: 'security', position: 'Охоронець', phone: '+380501234530', hire_date: '2023-05-15', color: '#94A3B8' },
    ];

    for (const s of staff) {
        await pool.query(
            `INSERT INTO staff (name, department, position, phone, hire_date, color, telegram_username)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [s.name, s.department, s.position, s.phone, s.hire_date, s.color, s.telegram_username || null]
        );
    }

    // Seed schedule for current week + next week (14 days)
    const staffRows = await pool.query('SELECT id, department FROM staff ORDER BY id');
    const today = new Date();
    for (let d = -7; d <= 14; d++) {
        const date = new Date(today);
        date.setDate(today.getDate() + d);
        const dateStr = date.toISOString().split('T')[0];
        const dayOfWeek = date.getDay(); // 0=Sun, 6=Sat

        for (const row of staffRows.rows) {
            let status = 'working';
            let shiftStart = '09:00';
            let shiftEnd = '18:00';
            let note = null;

            // Weekend logic — some departments have rotating weekends
            if (dayOfWeek === 0) {
                // Sunday — most off, animators/cafe work
                if (!['animators', 'cafe'].includes(row.department)) {
                    status = 'dayoff'; shiftStart = null; shiftEnd = null;
                }
            }

            // Animators: shift schedule (some work weekdays, some weekends)
            if (row.department === 'animators') {
                shiftStart = '10:00'; shiftEnd = '20:00';
                // Rotate: even IDs work Mon-Wed-Fri-Sun, odd Tue-Thu-Sat
                const isEven = row.id % 2 === 0;
                if (isEven && [2, 4, 6].includes(dayOfWeek)) { status = 'dayoff'; shiftStart = null; shiftEnd = null; }
                if (!isEven && [1, 3, 5].includes(dayOfWeek)) { status = 'dayoff'; shiftStart = null; shiftEnd = null; }
            }

            // Cafe: longer hours on weekends
            if (row.department === 'cafe') {
                shiftStart = '08:00'; shiftEnd = '19:00';
                if ([0, 6].includes(dayOfWeek)) { shiftStart = '08:00'; shiftEnd = '21:00'; }
                // One day off per week, rotated by ID
                if ((row.id + d) % 7 === 3) { status = 'dayoff'; shiftStart = null; shiftEnd = null; }
            }

            // Admin: standard Mon-Fri
            if (row.department === 'admin') {
                shiftStart = '09:00'; shiftEnd = '18:00';
                if ([0, 6].includes(dayOfWeek)) { status = 'dayoff'; shiftStart = null; shiftEnd = null; }
            }

            // Tech: Mon-Sat, Sun off
            if (row.department === 'tech') {
                shiftStart = '08:00'; shiftEnd = '17:00';
                if (dayOfWeek === 0) { status = 'dayoff'; shiftStart = null; shiftEnd = null; }
                if (dayOfWeek === 6) { shiftEnd = '14:00'; }
            }

            // Cleaning: every day, alternating shifts
            if (row.department === 'cleaning') {
                shiftStart = row.id % 2 === 0 ? '07:00' : '14:00';
                shiftEnd = row.id % 2 === 0 ? '15:00' : '22:00';
                if ((row.id + d) % 7 === 0) { status = 'dayoff'; shiftStart = null; shiftEnd = null; }
            }

            // Security: 12h shifts, rotating
            if (row.department === 'security') {
                shiftStart = row.id % 2 === 0 ? '08:00' : '20:00';
                shiftEnd = row.id % 2 === 0 ? '20:00' : '08:00';
                if (d % 2 === (row.id % 2)) { status = 'dayoff'; shiftStart = null; shiftEnd = null; }
            }

            // Sprinkle some vacations / sick leaves
            if (d >= 2 && d <= 5 && row.id === 7) { status = 'vacation'; shiftStart = null; shiftEnd = null; note = 'Відпустка'; }
            if (d >= 0 && d <= 2 && row.id === 18) { status = 'sick'; shiftStart = null; shiftEnd = null; note = 'Лікарняний'; }
            if (d >= 3 && d <= 8 && row.id === 25) { status = 'vacation'; shiftStart = null; shiftEnd = null; note = 'Відпустка'; }

            await pool.query(
                `INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status, note)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (staff_id, date) DO NOTHING`,
                [row.id, dateStr, shiftStart, shiftEnd, status, note]
            );
        }
    }
}

const { configured, scopedPool } = require('../services/leadQaScope');
module.exports = { pool: configured ? scopedPool(pool) : pool, initDatabase, generateBookingNumber, generateCertCode };
