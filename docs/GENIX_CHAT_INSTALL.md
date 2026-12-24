# Genix Чат: інструкція для команди й перевірка на iPhone

## Для команди (один екран)

Genix Чат це єдиний застосунок CRM для телефона. Він відкривається на чатах, поруч розділ «Мої задачі».

**Уже маєте іконку «Event Genix»?** Вона відкриває те саме. Перевстановлювати нічого не треба.

1. Відкрийте на телефоні **eventgenix.app/install** або наведіть камеру на QR-код із цієї сторінки на комп’ютері.
2. **iPhone:** відкрийте сторінку в Safari, натисніть «Поділитися», потім «На екран Додому» і «Додати».
   **Android:** відкрийте сторінку в Chrome, натисніть «Встановити Genix Чат». Якщо кнопки немає: меню «⋮», потім «Додати на головний екран».
3. Відкрийте іконку й увійдіть зі своїм звичайним логіном CRM.
4. Коли чат запропонує сповіщення, натисніть «Увімкнути» й дозвольте їх.
5. Перевірте: у чаті «Ще» (три крапки) → «Перевірити сповіщення» → «Надіслати тест».

Звук сповіщення вибирає телефон. Беззвучний режим і «Фокус» його вимикають. Звуки самого чату грають, лише поки чат відкрито.

Якщо сповіщення не приходять на iPhone: потрібна iOS 16.4 або новіша, і чат треба відкривати з іконки, а не в Safari.
Повна CRM відкривається в браузері, а на комп’ютері також у встановленому застосунку Event Genix, як і раніше.

**Дві іконки на одному iPhone.** Кожна має власний вхід і власні сповіщення. Якщо сповіщення ввімкнено в обох, вони приходять двічі.
Щоб лишити одну: спершу ввімкніть і перевірте сповіщення в «Genix Чат», тоді видаліть «Event Genix».

## Перевірка на справжньому iPhone

Нічого з цього списку ще не перевірено на справжньому iPhone. Пройти двічі: на iOS 16.4+ і на поточній iOS.
Сповіщення надсилати лише між тестовими акаунтами.

- [ ] Сторінка `/install` у Safari показує кроки для iPhone, стрілка вказує на «Поділитися».
- [ ] «На екран Додому» пропонує назву «Genix Чат» і золоту іконку з бульбашкою.
- [ ] «На екран Додому» з будь-якої іншої сторінки CRM у Safari (наприклад, з таймлайна) теж пропонує «Genix Чат».
- [ ] Стара іконка «Event Genix», додана до цього оновлення, відкриває чати без перевстановлення, а після виходу спершу вхід.
- [ ] Сповіщення приходить на стару іконку після оновлення, і дотик відкриває потрібний канал.
- [ ] Перше відкриття веде на вхід, а після входу одразу в чат.
- [ ] Угорі лише «Чати» і «Мої задачі», кнопки ☰ немає; «Мої задачі» показує тільки «Мій день».
- [ ] У розмові кнопка «‹ Чати» повертає до списку розмов.
- [ ] Чат пропонує ввімкнути сповіщення; після дозволу «Ще» → «Перевірити сповіщення» → «Надіслати тест» показує сповіщення.
- [ ] Застосунок закрито: сповіщення приходить, дотик відкриває потрібний канал.
- [ ] Застосунок закрито: сповіщення про задачу відкриває потрібну задачу.
- [ ] Після відкриття зі сповіщення вгорі так само лише два розділи.
- [ ] Відкрита повна CRM після дотику до сповіщення лишається на своїй сторінці.
- [ ] Після наступного релізу застосунок оновлюється без перевстановлення.

## Перевірка на справжньому Android

Теж ще не пройдено на справжньому телефоні.

- [ ] Без жодної іконки: Chrome на `/install` і на таймлайні пропонує один застосунок, «Genix Чат».
- [ ] Стара іконка «Event Genix» лишилась на місці, має ту саму назву й відкриває чати.
- [ ] Сповіщення приходить один раз, дотик відкриває потрібний канал.

## Відомі межі

- **Стара іконка зберігає назву «Event Genix».** Перейменувати чи прибрати її з телефона CRM не може.
- **Android зі встановленою «Event Genix».** Обидва застосунки мають scope `/`, тому Chrome може не запропонувати
  кнопку встановлення «Genix Чат». Вона й не потрібна: стара іконка відкриває те саме. На справжньому Android не перевірено.
- **Свій стартовий екран.** Якщо людина вибрала його в мобільному меню, стара іконка відкриває цей екран, а не чати, як і «Genix Чат».
- **Android і Windows, холодний старт зі сповіщення.** Якщо Genix Чат закрито, нове вікно відкривається одразу в його режимі
  (якщо застосунок запускали на цьому пристрої за останні 30 днів). Але в якому саме вікні відкрити адресу (Genix Чат, стара CRM чи вкладка),
  вирішують система і браузер: обидва застосунки мають scope `/`. Гарантію дав би лише окремий піддомен.
- **iPhone.** Кожна іконка має власне сховище й власну підписку, тому сповіщення Genix Чату відкриває саме його.
- Два розділи лише спрощують застосунок. Доступ до сторінок, як і раніше, визначають права акаунта.

## Technical notes

- `chat-manifest.json` (`id: /chat`) is separate from `manifest.json`; `/install` is public and static.
- Do not change `id`, `scope` or `start_url` in either manifest: installed icons are matched by them.
- One icon on phones (`js/mobile-navigation.js`): in a phone browser every page with the menu links `chat-manifest.json`, so only
  Genix Чат is offered. Installed windows and computers keep the page's own manifest.
- The old icon opens `/?source=crm-app`, or a bare `/` when it was added to an iPhone before 2026-12-20. The first page of such a window
  leaves the `crm:resume-chat` note, and `js/auth.js` opens the chats once the person is signed in. `/` opened later from the menu is
  the timeline as usual. On a computer the installed CRM still opens the CRM.
- `js/chat-app-mode.js` decides whether the window is the chat app, replaces the CRM menu with the two sections and
  announces the window to `sw.js`. The sidebar component does not render, bind or poll there.
- `sw.js` keeps the announced window ids in Cache Storage (`genix-chat-app-windows`), because a stopped worker loses its
  memory. A tap goes to a chat app window, else to a chat page already open, else to a new window; it never navigates a CRM window.
- `images/install-qr.svg` is generated with `qrcode` (margin 4, level M); `tests/chat-app-install.test.js` regenerates and compares it.
- Browser checks: `npm run test:browser:chat-app-install`, `npm run test:browser:chat-app-shell` (`CHAT_APP_SHOT_DIR` saves screenshots),
  `node tests/browser/mobile-navigation-browser-smoke.js` (offered app and the old icon).
