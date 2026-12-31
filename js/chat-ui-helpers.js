/*
 * ChatUiHelpers - small pure helpers for the chat page (package 2, stream C).
 *
 * - Kyiv time for "Свій час" (deferred send and reminders): the wall clock the
 *   user types is always read as Europe/Kyiv, whatever the device time zone is.
 * - File size text: bytes below 1 KB stay in bytes ("49 Б", never "0.0 КБ").
 * - Unresolved template placeholders ("| {label}") are removed at render time;
 *   stored rows are never rewritten.
 *
 * - "@login" mentions: the server (services/chatService.js) uses the same parser.
 *
 * No DOM access, so it runs under `node --test`.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatUiHelpers = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var KYIV_TZ = 'Europe/Kyiv';
    var WALL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
    var formatter = null;

    function getFormatter() {
        if (!formatter) {
            formatter = new Intl.DateTimeFormat('en-GB', {
                timeZone: KYIV_TZ,
                hourCycle: 'h23',
                year: 'numeric', month: '2-digit', day: '2-digit',
                hour: '2-digit', minute: '2-digit', second: '2-digit'
            });
        }
        return formatter;
    }

    function pad(n) { return String(n).length < 2 ? '0' + n : String(n); }

    /** Kyiv wall-clock parts of an instant. */
    function kyivParts(date) {
        var parts = {};
        getFormatter().formatToParts(date).forEach(function (p) {
            if (p.type !== 'literal') parts[p.type] = parseInt(p.value, 10);
        });
        return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute, second: parts.second };
    }

    /** Offset of Kyiv from UTC in ms at the given instant (+2h winter, +3h summer). */
    function kyivOffsetMs(date) {
        var p = kyivParts(date);
        var asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
        return asUtc - Math.floor(date.getTime() / 1000) * 1000;
    }

    /** "2026-12-17T09:30" typed in Kyiv time -> Date (the real instant), or null. */
    function kyivWallToDate(value) {
        var m = WALL_RE.exec(String(value || '').trim());
        if (!m) return null;
        var wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0);
        var utc = wall - kyivOffsetMs(new Date(wall));
        utc = wall - kyivOffsetMs(new Date(utc));
        var result = new Date(utc);
        return isNaN(result.getTime()) ? null : result;
    }

    /** Date -> "YYYY-MM-DDTHH:mm" in Kyiv time, the format of <input type="datetime-local">. */
    function dateToKyivWall(date) {
        var p = kyivParts(date);
        return p.year + '-' + pad(p.month) + '-' + pad(p.day) + 'T' + pad(p.hour) + ':' + pad(p.minute);
    }

    /** Tomorrow at `hour`:00 Kyiv time, counted from `now`. */
    function kyivTomorrowAt(hour, now) {
        var p = kyivParts(now || new Date());
        var next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
        var wall = next.getUTCFullYear() + '-' + pad(next.getUTCMonth() + 1) + '-' + pad(next.getUTCDate()) + 'T' + pad(hour) + ':00';
        return kyivWallToDate(wall);
    }

    /** Short "17 груд., 09:30" text in Kyiv time. */
    function formatKyivShort(date) {
        return date.toLocaleString('uk-UA', { timeZone: KYIV_TZ, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    }

    function formatFileSize(bytes) {
        var n = Number(bytes);
        if (!isFinite(n) || n < 0) return '';
        if (n === 0) return '0 Б';
        if (n < 1024) return '< 1 КБ';
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' КБ';
        return (n / (1024 * 1024)).toFixed(1) + ' МБ';
    }

    /** "PDF", "JPEG": the extension of the name, else the MIME subtype, else "Файл". */
    function fileTypeLabel(name, type) {
        var ext = /\.([a-z0-9]{1,5})$/i.exec(String(name || ''));
        var subtype = /\/([a-z0-9]{1,5})$/i.exec(String(type || ''));
        return ext ? ext[1].toUpperCase() : subtype ? subtype[1].toUpperCase() : 'Файл';
    }

    // Keys used by the automatic chat rule templates (db/migrations/098_chat_system_events.sql).
    var PLACEHOLDER_KEYS = 'label|program_name|program|date|time|amount|description|title|name|customer_name|phone|room|guests|count|status';
    var PLACEHOLDER_AFTER_SEPARATOR = new RegExp('\\s*[|·—-]\\s*\\{(?:' + PLACEHOLDER_KEYS + ')\\}', 'g');
    var PLACEHOLDER_ANY = new RegExp('\\{(?:' + PLACEHOLDER_KEYS + ')\\}', 'g');

    /** Removes "{label}" and the " | " that introduced it. Text without placeholders is returned as is. */
    function stripPlaceholders(text) {
        if (text == null) return text;
        var source = String(text);
        if (source.indexOf('{') === -1) return source;
        return source
            .replace(PLACEHOLDER_AFTER_SEPARATOR, '')
            .replace(PLACEHOLDER_ANY, '')
            .replace(/[ \t]{2,}/g, ' ')
            .replace(/[ \t]+$/gm, '')
            .replace(/^\s*[|·]\s+/gm, '')
            .trim();
    }

    /** Pin and unpin: both people in a direct chat; elsewhere moderators and the author. */
    function canPinMessage(isOwn, chat) {
        return !!(chat.isDm || isOwn || chat.canModerate);
    }

    /**
     * The message menu as data: which actions one message offers, in menu order.
     * `message` is {kind, isOwn, isDeleted, isForwarded, hasThread, fitsBooking},
     * `chat` is {isDm, canModerate, canPurchase, writeBlocked, readOnly, canDelegate}; in a read-only chat nothing offers to answer.
     * The server checks every action again; this list only decides what is shown.
     */
    function messageMenuActions(message, chat) {
        if (message.isDeleted) return [];
        var own = !!message.isOwn;
        var inChannel = !chat.isDm;
        var moderates = inChannel && !!chat.canModerate;
        var canDelete = own || moderates;
        if (message.kind === 'sticker' || message.kind === 'gif') {
            return ['reply', 'forward', 'select'].concat(canDelete ? ['delete'] : []);
        }
        var canAnswer = !chat.readOnly;
        return [
            ['copy', true],
            ['reply', canAnswer],
            ['edit', own && message.kind !== 'poll' && !message.isForwarded && !chat.writeBlocked],
            ['pin', canPinMessage(own, chat)],
            ['react', true],
            ['profile', !own && canAnswer],
            ['dm', inChannel && !own && canAnswer],
            // Two people need no new thread in their own chat; one that exists stays reachable.
            ['thread', canAnswer && (inChannel || !!message.hasThread)],
            ['forward', true],
            ['readers', inChannel && own],
            ['bookmark', true],
            ['remind', true],
            ['mark-important', moderates],
            ['purchase-need', !!chat.canPurchase && canAnswer && message.kind !== 'poll'],
            // A request gets its task from «Беру».
            ['create-task', message.kind !== 'request'],
            ['to-booking', !!message.fitsBooking],
            ['delegate-agent', !!chat.canDelegate && canAnswer && !message.kind],
            ['select', true],
            ['delete', canDelete]
        ].filter(function (row) { return row[1]; }).map(function (row) { return row[0]; });
    }

    var QUOTE_PART_MAX = 300;
    // After these a full stop ends no sentence.
    var ABBREVIATION = /(?:^|[\s(])(?:м|вул|просп|пл|буд|кв|ст|р|тел|ім|обл|див|напр|т|д)\.$/i;

    /** The quoted piece as it is stored, or '' when the text does not contain it (any more). */
    function quotedPart(text, part) {
        if (typeof part !== 'string') return '';
        var flat = function (value) { return String(value == null ? '' : value).replace(/\s+/g, ' ').trim(); };
        // Half of an emoji at the cut cannot be stored.
        var piece = flat(part).slice(0, QUOTE_PART_MAX).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '').trim();
        return piece && flat(text).indexOf(piece) !== -1 ? piece : '';
    }

    /** Sentences and lines of a message, in order: what a person can quote by itself. */
    function textParts(text) {
        var parts = [];
        String(text == null ? '' : text).split(/\n+/).forEach(function (line) {
            var from = 0;
            line.replace(/[.!?…]+["»”)]*\s+/g, function (end, at) {
                var part = line.slice(from, at + end.length).trim();
                if (ABBREVIATION.test(part)) return end;
                parts.push(part);
                from = at + end.length;
                return end;
            });
            parts.push(line.slice(from).trim());
        });
        return parts.filter(function (part) { return /[^\s.!?…*_~`-]/.test(part); });
    }

    // The one rule for "@login", used by the server (who is notified) and the page (what is
    // highlighted). Dots and hyphens belong to the login only between its letters, so the full
    // stop or the dash that ends a sentence stays outside: "@test.manager." -> "test.manager".
    var MENTION_RE = /\B@(\w+(?:[.-]\w+)*)/g;

    // «@зміна» calls everyone in the chat who is on shift at that moment.
    var SHIFT_WORD = 'зміна';
    var SHIFT_MENTION_RE = /(^|[^\p{L}\p{N}_@])@зміна(?![\p{L}\p{N}_])/giu;

    function mentionsShift(text) {
        return String(text == null ? '' : text).search(SHIFT_MENTION_RE) !== -1;
    }

    /** «Без звуку» yields to «Терміново»: an urgent mention must be heard. */
    function isSilentMessage(message) {
        var meta = message && message.metadata || {};
        return meta.silent === true && meta.urgentMention !== true;
    }

    /** Logins mentioned in a text, each once, in order. */
    function mentionedLogins(text) {
        var logins = [];
        String(text == null ? '' : text).replace(MENTION_RE, function (match, login) {
            if (logins.indexOf(login) === -1) logins.push(login);
            return match;
        });
        return logins;
    }

    /**
     * Wraps mentions for display. The argument must already be escaped HTML.
     * nameOf(login) gives the escaped name to show instead of the login.
     */
    function highlightMentions(safeHtml, nameOf) {
        return String(safeHtml).replace(MENTION_RE, function (match, login) {
            return '<span class="chat-mention">@' + ((nameOf && nameOf(login)) || login) + '</span>';
        }).replace(SHIFT_MENTION_RE, '$1<span class="chat-mention">@' + SHIFT_WORD + '</span>');
    }

    /** The same for one-line previews: plain text in, plain text out. */
    function nameMentions(text, nameOf) {
        return String(text == null ? '' : text).replace(MENTION_RE, function (match, login) {
            return '@' + (nameOf(login) || login);
        });
    }

    /** The «@» list: a login, or a name whose first, last or any other word starts with what was typed. */
    function mentionMatches(user, query) {
        var typed = String(query || '').toLocaleLowerCase('uk-UA').replace(/[ʼ’`]/g, "'");
        var name = String(user.displayName || '').toLocaleLowerCase('uk-UA').replace(/[ʼ’`]/g, "'").trim();
        return String(user.username || '').toLowerCase().indexOf(typed) === 0 ||
            (' ' + name).indexOf(' ' + typed) !== -1;
    }

    // Names are stored both ways: «Коваль Сергій» on staff cards, «Сергій Коваль» on old accounts.
    // Where the card keeps the parts they decide; otherwise a known first name does.
    var FIRST_NAMES = (' адам аліна аліса алла альбіна анастасія анатолій ангеліна андрій анжела анна антон антоніна аріна ' +
        'артем артур богдан богдана борис вадим валентин валентина валерій валерія варвара василь василина вероніка ' +
        'вікторія віктор віолетта віра віталій віталіна владислав владислава володимир вʼячеслав галина ганна георгій ' +
        'гліб григорій данило дарина дарія дарʼя денис діана дмитро едуард ельвіра емма євген євгеній євгенія єва єгор ' +
        'єлизавета жанна захар зінаїда зоряна зоя іван іванна ігор ілля ілона інга інна ірина каміла карина каріна ' +
        'катерина кирило кіра кіріл клавдія костянтин крістіна ксенія лариса леонід леся лідія лілія любов людмила ' +
        'максим маргарита марина марія марʼяна марк марко марта матвій мелана милана микита микола мирослав мирослава ' +
        'михайло надія назар назарій наталія наталя нестор ніка ніна оксана олег олександр олександра олексій олена ' +
        'олеся ольга орест остап павло петро поліна раїса регіна роман руслан руслана світлана святослав семен сергій ' +
        'соломія софія станіслав станіслава степан таїсія тамара тарас тетяна тимофій тимур уляна федір христина ' +
        'юліан юліана юлія юрій ярина ярослав ярослава яна ' +
        // Everyday short forms: accounts are often named «Ліза Дар», not «Єлизавета Дар».
        'іра іруся ліза даша женя жека лера катя настя саша сашко маша оля юля таня аня вова діма ' +
        'льоша олекса міша коля толя віка влад влада макс лена наташа світа алла ваня вася гріша ' +
        'діма женька костя ксюша люда люба марічка надя ніка паша петя рома сергійко серьожа славік ' +
        'слава соня стас тоня тома федя юра яся яр ').replace(/[ʼ’`]/g, "'");
    var PATRONYMIC_RE = /(?:ович|йович|івна|ївна|льович|ич)$/i;

    // A double name («Анна-Марія») is a first name when both of its halves are.
    function isFirstName(word) {
        return String(word).toLowerCase().replace(/[ʼ’`]/g, "'").split('-').every(function (part) {
            return !!part && FIRST_NAMES.indexOf(' ' + part + ' ') !== -1;
        });
    }

    /** «Сергій К.»: the first name and the first letter of the family name. */
    function shortPersonName(name, parts) {
        var given = parts && parts.givenName && String(parts.givenName).trim();
        var family = parts && parts.familyName && String(parts.familyName).trim();
        if (!given || !family) {
            var words = String(name == null ? '' : name).trim().split(/\s+/).filter(function (word) {
                return /^[A-Za-z\u00C0-\u024F\u0400-\u04FF]/.test(word);
            });
            if (words.length < 2) return words[0] || String(name == null ? '' : name).trim();
            var familyFirst = (words.length > 2 && PATRONYMIC_RE.test(words[2])) ||
                (!isFirstName(words[0]) && (isFirstName(words[1]) || /^[\u0400-\u04FF]/.test(words[0])));
            given = words[familyFirst ? 1 : 0];
            family = words[familyFirst ? 0 : words.length - 1];
        }
        return given + ' ' + family.charAt(0).toLocaleUpperCase('uk-UA') + '.';
    }

    /** The end of a temporary status. `choice` is minutes, 'day' (until midnight in Kyiv) or '' for no end. */
    function statusUntil(choice, now) {
        if (!choice) return null;
        if (choice === 'day') return kyivTomorrowAt(0, now);
        return new Date(now.getTime() + Number(choice) * 60000);
    }

    /** False once the time of a temporary status is over. */
    function isStatusLive(until, now) {
        return !until || new Date(until).getTime() > now.getTime();
    }

    /** «Перерва · до 14:30». */
    function statusLabel(text, until, now) {
        if (!text || !isStatusLive(until, now)) return '';
        if (!until) return text;
        var midnight = kyivTomorrowAt(0, now);
        if (new Date(until).getTime() === midnight.getTime()) return text + ' · до кінця дня';
        return text + ' · до ' + new Date(until).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: KYIV_TZ });
    }

    return {
        KYIV_TZ: KYIV_TZ,
        statusUntil: statusUntil,
        isStatusLive: isStatusLive,
        statusLabel: statusLabel,
        shortPersonName: shortPersonName,
        nameMentions: nameMentions,
        mentionedLogins: mentionedLogins,
        mentionsShift: mentionsShift,
        SHIFT_WORD: SHIFT_WORD,
        isSilentMessage: isSilentMessage,
        highlightMentions: highlightMentions,
        mentionMatches: mentionMatches,
        kyivWallToDate: kyivWallToDate,
        dateToKyivWall: dateToKyivWall,
        kyivTomorrowAt: kyivTomorrowAt,
        formatKyivShort: formatKyivShort,
        formatFileSize: formatFileSize,
        fileTypeLabel: fileTypeLabel,
        stripPlaceholders: stripPlaceholders,
        canPinMessage: canPinMessage,
        messageMenuActions: messageMenuActions,
        quotedPart: quotedPart,
        textParts: textParts
    };
}));
