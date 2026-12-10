(() => {
    'use strict';

    const $ = id => document.getElementById(id);
    const panel = $('invitationStudio');
    const message = $('invitationMessage');
    const canvas = $('invitationPostcard');
    const download = $('downloadPostcard');
    const feedback = $('invitationFeedback');
    const dateFormat = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const numberFormat = new Intl.NumberFormat('uk-UA');
    let artwork;
    let revision = 0;

    function date(value) {
        return dateFormat.format(new Date(value + 'T00:00:00Z'));
    }

    function loadImage(src) {
        const image = new Image();
        return new Promise((resolve, reject) => {
            image.onload = () => resolve(image);
            image.onerror = reject;
            image.src = src;
        });
    }

    function wrap(context, text, width) {
        const lines = [];
        let line = '';
        for (const word of text.trim().split(/\s+/)) {
            const combined = line ? line + ' ' + word : word;
            if (context.measureText(combined).width <= width) {
                line = combined;
                continue;
            }
            if (line) lines.push(line);
            line = '';
            for (const char of word) {
                if (context.measureText(line + char).width > width) {
                    lines.push(line);
                    line = '';
                }
                line += char;
            }
        }
        return [...lines, line];
    }

    function paint(background, logo, title, rows) {
        const context = canvas.getContext('2d');
        context.drawImage(background, 0, 0, canvas.width, canvas.height);
        context.drawImage(logo, 68, 49, 52, 52);
        context.textBaseline = 'top';
        context.fillStyle = '#650e19';
        context.font = 'bold 32px Georgia, serif';
        context.fillText('EventGenix', 134, 53);
        context.font = 'bold 124px Georgia, serif';
        context.fillText('Таємний', 58, 120);
        context.fillText('Санта', 58, 245);
        context.fillStyle = '#1b3525';
        context.font = 'italic 46px Georgia, serif';
        let lines = wrap(context, title, 936);
        if (lines.length > 2) {
            context.font = 'italic 35px Georgia, serif';
            lines = wrap(context, title, 936);
        }
        let y = 395;
        for (const line of lines) {
            context.fillText(line, 62, y);
            y += 48;
        }
        y += 24;
        context.strokeStyle = '#803743';
        context.lineWidth = 2;
        context.font = '600 35px Arial, sans-serif';
        for (const row of rows) {
            context.beginPath();
            context.moveTo(62, y);
            context.lineTo(984, y);
            context.stroke();
            y += 13;
            for (const line of wrap(context, row, 922)) {
                context.fillText(line, 62, y);
                y += 43;
            }
            y += 12;
        }
    }

    async function render(event, url) {
        const id = ++revision;
        panel.hidden = !event.guestRegistration || !event.registration_open;
        download.disabled = true;
        feedback.textContent = '';
        if (panel.hidden) return;

        const time = event.draw_time ? ', ' + event.draw_time + ' за Києвом' : '';
        const budget = event.budget ? 'Бюджет подарунка — ' + numberFormat.format(event.budget) + ' грн' : '';
        const registration = 'Реєстрація до ' + date(event.registration_closes) + (time || ' включно');
        const draw = 'Жеребкування — ' + date(event.draw_date) + time;
        const gift = (event.postal ? 'Відправ подарунок Новою поштою до ' : 'Вручи подарунок особисто ') + date(event.gift_date);
        const rows = [budget, registration, draw, gift].filter(Boolean);
        message.value = [
            '🎁 Таємний Санта — ' + event.title,
            rows.join('\n'),
            'Долучитися до гри\n' + url
        ].join('\n\n');
        canvas.hidden = true;
        try {
            artwork ||= Promise.all([
                loadImage('/images/secret-santa/invitation-background.png?v=0.85.79'),
                loadImage('/images/brand/event-genix-logo.png')
            ]).catch(error => { artwork = null; throw error; });
            const [background, logo] = await artwork;
            if (id !== revision) return;
            paint(background, logo, event.title, rows);
            canvas.hidden = false;
            download.disabled = false;
        } catch {
            if (id === revision) feedback.textContent = 'Листівку не вдалося завантажити. Текст запрошення доступний.';
        }
    }

    $('copyInvitationMessage').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(message.value);
            feedback.textContent = 'Текст запрошення скопійовано.';
        } catch {
            message.focus();
            message.select();
            feedback.textContent = 'Текст виділено. Скопіюйте його з поля.';
        }
    });

    download.addEventListener('click', () => {
        const id = revision;
        download.disabled = true;
        canvas.toBlob(blob => {
            if (id !== revision) return;
            download.disabled = false;
            if (!blob) {
                feedback.textContent = 'Не вдалося створити PNG. Спробуйте ще раз.';
                return;
            }
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = 'secret-santa-invitation.png';
            document.body.append(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
            feedback.textContent = 'Листівка готова до завантаження.';
        }, 'image/png');
    });

    window.SantaInvitation = { render };
})();
