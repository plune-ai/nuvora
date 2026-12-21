# Hyperbox × Nuvora: дослідження, висновки та план open-source перезапуску

**Дата:** 2026-12-21
**Статус:** аналітичний документ для ухвалення рішень оператором (це не ADR; рішення ще не зафіксовані)
**Джерела:**

- `https://github.com/daedlock/hyperbox` — клон HEAD `aaabd17` від 2026-12-21, `README.md`, `CLAUDE.md`, `CONTEXT.md`, `Cargo.toml`, `crates/*/Cargo.toml`, `docs/adr/*`, `LICENSE`
- локальний репозиторій `plune-ai/nuvora` (`main` = `9660d53`, 2026-11-10) і гілка `feat/rust-migration` (`dd854fe`, 2026-12-19, у сусідній теці `nuvora-rust`)
- GitHub issues/PRs `plune-ai/nuvora`, `docs/architecture.md`, `docs/user-guide.md`, `CHANGELOG.md`, `docs/rust-migration.md`
- дизайн: `AI-documents/nuvora/` (`design/`, `Nuvora Design System/`, `ARCHITECTURE.md`, `ROADMAP.md`)
- публічні сторінки Mailbird (`getmailbird.com`, `/pricing/`) та довідкові джерела про донати (див. розділ 7)

---

## 0. Головні висновки (TL;DR)

1. **Hyperbox — не конкурент, а референс-архітектура.** Це молодий (створений 29.11.2026) але дуже швидкий Rust-проєкт: 31 crate, ~285 тис. рядків Rust + 731 QML-файл, Qt 6/QML через `cxx-qt`, повністю без вбудованого браузера (litehtml + GPU-рендер), власний MCP-сервер, AI через локальних агентів (Claude Code, Codex, ACP), календар/CalDAV/Graph/JMAP/Gmail API, ~1250 зірок і GPL-3.0-or-later. Він показує, **як** варто розкладати код і тестувати поштовий клієнт, але **його код не можна брати** в проєкт із ліцензією «безкоштовно для людей, платно для компаній» (див. розділ 6).
2. **Nuvora (Electron/React, TS) вже функціонально сильна.** ~12,9 тис. рядків TypeScript у `src/main`, 97 тестових файлів, ~1131 тест-кейс, 16 SQL-міграцій, повний огляд архітектури. Реалізовано IMAP/SMTP/POP3, OAuth Google/Microsoft, sync (initial/incremental/IDLE), FTS5, правила, snooze, scheduled/undo send, контакти, підписи, інтеграції, календар, AI (summary/draft/tone/continue), Privacy Hub, бекап/імпорт/експорт, трей, мультивікно. Це готовий **виконуваний специфікат** для Rust-версії.
3. **Nuvora Rust (`feat/rust-migration`) — поки лише офлайн-каркас.** ~4 тис. рядків Rust: перевірка схеми SQLite, Inbox-пагінація, FTS-пошук, читання plain-text, прапорці/зірки, чернетки, move Inbox→Archive, outbox-стан-машина, read-only IMAP через loopback TLS, розбір plain MIME, Tauri-прев'ю з оригінальним React-рендерером. У `docs/rust-migration.md` прямо сказано: це **не паритет** — немає реального sync/відправки/OAuth/keyring/HTML-пошти/календаря/інтеграцій/оновлення.
4. **Ціль «повністю Rust» треба розділити на дві частини:** ядро (обов'язково Rust: сховище, протоколи, sync, MIME, календар, AI/MCP, безпека) і UI. Зараз UI — React у Tauri WebView (це все ще браузерний рушій). Якщо ціль — «як Hyperbox, без браузера», доведеться обирати нативний UI-стек (Qt 6/QML як у Hyperbox, Slint, GPUI, iced). Рекомендація: **етап 1 — Rust-ядро + поточний React UI у Tauri (швидко до паритету), етап 2 — окреме рішення про нативний рендеринг листів і UI**.
5. **«Open source, безкоштовно для приватного використання, платно для компаній» — це не OSI open source.** Визначення Open Source забороняє дискримінацію за сферою використання; GPL-3.0 тим більше дозволяє комерційне використання без платежів. Щоб отримати бажану модель, треба свідомо вибрати source-available ліцензію (PolyForm Noncommercial, BSL 1.1, FSL) + CLA + комерційну ліцензію **або** справжній OSS (GPL/AGPL/MIT) + окремий платний Enterprise-пакет/open-core. Деталі й компроміси — у розділі 6.
6. **GPL-код Hyperbox несумісний із «non-commercial / paid enterprise» моделлю.** Будь-яке запозичення коду/QML/тестів/патчів litehtml із Hyperbox зробить Nuvora похідним твором під GPL-3.0. Брати можна **ідеї, архітектурні патерни, протокольні знання, публічні стандарти** — реалізовувати їх власним кодом (clean-room). Виняток — вільні залежності (rusqlite MIT, rustls Apache-2.0/MIT/ISC, mail-parser, litehtml BSD-3-Clause, Qt LGPLv3) за умови дотримання їхніх умов.
7. **Mailbird — за публічними джерелами не російська компанія:** заснована у 2012 в Балі датчанами Michael Olsen і Michael Bodekaer, юридично Mailbird Inc. (Sacramento, CA). Тезу «російський бізнес» варто перевірити окремо й не будувати на ній маркетинг; ціль «безкоштовна альтернатива Mailbird для людей + платний Enterprise» від цього не залежить.
8. **Чого не вистачає до паритету з Mailbird Next:** Exchange/EWS (у нас лише в backlog #92), синхронізація контактів із провайдерами, календар Microsoft 365 / CalDAV (зараз Google read-only + локальний), snippets/шаблони листів, блокування відправників, 45+ інтеграцій (у нас 6 вбудованих + custom), мобільні застосунки, відкрите AI-погодження/MCP-сервер для агентів (у нас лише власний AI-хелпер), «нагадування, якщо немає відповіді», відстеження відкриттів (свідомо суперечить приватності — радимо не робити, а лише блокувати трекінг), авто-оновлення, підпис коду, i18n, a11y, фінальний реліз.
9. **Репозиторій до відкриття не готовий.** Він `private`, `license: null`, README каже «All rights reserved», у git лежать скріншоти/дизайн-бандли/`Nuvora.zip`, в ідентифікаторах залишився старий бренд `Mailbird` (`appId: ai.plune.mailbird`, `productName: Mailbird`, `mailbird.db`), 152 коміти зі скрембл-періоду. Оскільки репо ще приватне і форків немає, **доцільно зробити чисту історію (orphan commit)** після прибирання сміття й перевірки секретів, а старі задачі фаз 0–5 переглянути й перестворити під OSS-епіки (розділ 8).
10. **Донати з України для світу реальні:** GitHub Sponsors (Україна в списку payout-країн), Open Collective через Open Source Collective (виплати через Wise/PayPal), Donatello (укр. платформа, міжнародні картки + crypto через Whitepay), прямі крипто-гаманці. Не покладатися на Stripe-залежні сервіси (Ko-fi, Buy Me a Coffee, Liberapay) і PayPal як основний канал — Stripe в Україні офіційно не працює, PayPal для бізнес-прийому обмежений (деталі й посилання — розділ 7).

---

## 1. Hyperbox: факти та архітектура

### 1.1 Паспорт репозиторію (на 2026-12-21)

| Параметр                    | Значення                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Репо / опис                 | `daedlock/hyperbox` — «Hyper fast email client for the modern human, written in Rust. Linux, macOS and Windows.»                     |
| Створено / останній push    | 2026-11-29 / 2026-12-21                                                                                                              |
| Зірки / форки / open issues | 1 251 / 59 / 37                                                                                                                      |
| Ліцензія                    | GPL-3.0-or-later (`LICENSE`, `CONTRIBUTING.md`)                                                                                      |
| Стек                        | Rust 1.89+ (edition 2024), Qt 6 Quick/QML через cxx-qt, C++ (litehtml, cxx-qt), SQLite/FTS5, tokio                                   |
| Обсяг                       | 31 crate, 738 `.rs` файлів (~285 110 рядків), 731 QML-файл                                                                           |
| Платформи                   | Linux (x86_64, aarch64 beta), macOS (Apple silicon + Intel), Windows                                                                 |
| Позиціонування              | «без браузера всередині» (HTML-листи малює litehtml на GPU), local-first, календар + booking-лінки, AI-агенти через MCP, приватність |

### 1.2 Карта workspace (31 crate)

Crates без Qt (ядро, придатне як архітектурний референс):

| Crate         | Призначення                                                                     |
| ------------- | ------------------------------------------------------------------------------- |
| `core`        | доменна модель, сховище/синк/профіль                                            |
| `store`       | SQLite + FTS5, threading, пошук                                                 |
| `sync`        | per-account цикли синхронізації, черга дій, outbox на tokio                     |
| `mime`        | розбір RFC 5322, Automated Messages, збірка чернеток                            |
| `imap`        | IMAP (читання) + SMTP (надсилання) на rustls                                    |
| `jmap`        | JMAP (RFC 8620/8621)                                                            |
| `gmail`       | Gmail REST API v1 (labels, messages, history, send)                             |
| `graph`       | Microsoft Graph: пошта + календар (Outlook.com / M365)                          |
| `caldav`      | CalDAV: discovery (RFC 6764), читання, запис                                    |
| `ical`        | iCalendar парс/білд, модель подій, recurrence, зони                             |
| `auth`        | Google OAuth (PKCE, loopback), секрети в keyring                                |
| `net`         | спільний HTTP-транспорт, лімітери, backoff                                      |
| `providers`   | профілі провайдерів і ladder автоконфігурації                                   |
| `migrate`     | пошук акаунтів інших поштових клієнтів (без паролів)                            |
| `mcp`         | MCP-сервер: ключі, таблиця доступів, activity log, tools, stdio relay           |
| `ai`          | запуск локальних AI-агентів (Claude Code, Codex, ACP), стримінг, JSON-схеми     |
| `signature`   | модель підписів, дизайни, санітайзер, AI-задачі                                 |
| `spell`       | Hunspell-перевірка орфографії                                                   |
| `booking`     | клієнт сервісу бронювання (Desktop API, кеш, демо)                              |
| `avatars`     | аватари відправників                                                            |
| `keymap`      | конфи ключів, конфлікти                                                         |
| `tokens`      | дизайн-токени → генерація `Theme.qml`/`Icons.qml`, аудит контрасту (AAA, OKLCH) |
| `analytics`   | opt-in аналітика (типізовані події, черга, батчі)                               |
| `crash`       | краш/хенг-стеки, останні події                                                  |
| `demo`        | демо-пошта (RFC 5322), без мережі                                               |
| `conformance` | фейки IMAP/SMTP/Gmail/CalDAV/Graph/JMAP + failing store (dev-dependency)        |

Qt/QML-шар: `app` (~71 тис. рядків — QML UI + міст до core), `desktop` (платформні особливості ОС), `render` (QML-модуль рендера листів), `ui` (QML-бібліотека компонентів). Окремо `tools/`, `services/`, `packaging/`, `nix/`, `flake.nix`.

### 1.3 Ключові архітектурні рішення Hyperbox (з ADR)

- **ADR 0001 Workspace layout** — жорсткий поділ на crates без Qt і UI-шар; протоколи, сховище, синк тестуються без GUI.
- **ADR 0006 Mail core** — core/store/sync/mime окремо; інваріанти безпеки: недовірені дані (листи, JSON сервера, запити) не панікують, не потрапляють у SQL/заголовки/FTS без екранування; fuzz-подібні тести; мережа тільки rustls, без редіректів на інші хости, без URL/токенів у помилках; тести на «найгірший перерваний випадок» для операцій видалення пошти (бо два рев'ю знаходили втрату листів, яку звичайні тести не бачили).
- **ADR 0022 Рендер листів** — власний QML-елемент `MailDocument`: litehtml (vendored, BSD-3-Clause, з патчами Hyperbox) + вимірювання шрифтів Qt, scene graph nodes (текст/ректанги/зображення/кліпи). Layout у окремому `LayoutWorker` (не на GUI-потоці). Без WebEngine/Chromium/WebKit. Fidelity-harness: 24/26 публічних шаблонів <5% відхилення від Chromium, 40 реальних листів ~1.0% середньо. Це найбільша технічна інвестиція Hyperbox.
- **ADR 0013/0024 AI** — Hyperbox не має власного AI-рахунку: запускає **інструмент користувача** (Claude Code, Codex; з 21.12.2026 — ACP-протокол `agent-client-protocol`) у пісочниці, з JSON-схемою відповіді, таймаутами, лімітами виводу, ізоляцією env (без `CLAUDE*`/`CODEX_*` сесій), prompt через stdin. Опційно — з інструментами в окремій тимчасовій теці. Це може бути прямий референс для «агента для розбору пошти, нагадувань» у Nuvora.
- **ADR 0023 MCP-сервер** — окремий режим бінарника `hyperbox mcp` (не піднімає Qt/БД): stdio MCP, rmcp; доступ per-account / per-group (mail read/flags/move/trash/draft/send; calendar see/add/change/delete/answer/invite); командна шар shared з UI (`commands` → undo-кроки); tools: `search_threads`, `read_thread`, `organize_threads`, `undo`, drafts, send, calendar, settings (allow-list), signatures/snippets; **нічого не йде іншим людям без підтвердження** (send/RSVP/invite потребують approval-картки); Recent activity 30 днів з undo; ids з префіксами (`thr_`, `msg_` тощо); у результатах листи позначені як недовірені дані.
- **ADR 0025 signatures**, **0026 analytics**, **0027 migrate from other apps**, **0028 optimistic send / windows**, **0029 keymap** — додаткові патерни продуктової зрілості.

### 1.4 Сильні сторони, які варто перейняти (ідеї, не код)

1. **Crate-межі**: `store`, `mime`, `imap`, `sync`, `auth`, `providers`, `net`, `ical`, `mcp`, `ai`, `tokens`, `conformance` окремо — кожен тестується без GUI.
2. **Conformance-фейки** для всіх протоколів + loopback-тести TLS/IMAP/SMTP (у Nuvora вже є loopback-IMAP/TLS тести — розвивати в цьому напрямку).
3. **Правила безпеки для недовірених даних** і тести «найгіршого перерваного сценарію» для destructive-операцій (move/delete/expunge).
4. **Локальні AI-агенти замість власного API-ключа** + ACP/MCP як стандартний інтерфейс.
5. **MCP з гранулярними правами, undo, activity log і approval-карткою** — це прямо закриває запит «агент для розбору пошти, нагадувань».
6. **Undo на рівні команд**: UI і MCP викликають одну командну шар-функцію, яка повертає кроки для точного undo.
7. **Дизайн-токени як код**: OKLCH-токени → генерація теми; аудит контрасту тестами (AAA 7:1).
8. **Fidelity-harness для рендера листів** і фокус на «17 ms від кліку до листа».
9. **ADR-культура і нормативні документи** (`CONTEXT.md` — глосарій, `docs/adr/` — чому, а не як).

### 1.5 Обмеження та що не брати

- **GPL-3.0-or-later** — код, QML, тести, комментарі, патчі litehtml, токени — усе під GPL. Не копіювати в Nuvora, якщо Nuvora не буде повністю GPL-3.0 (див. розділ 6).
- **Немає POP3 і EWS/Exchange** (є IMAP/SMTP, JMAP, Gmail API, Graph). Nuvora вже має POP3 — не втратити.
- **Молодий проєкт** (3 тижні): величезна швидкість, але API може ще змінюватися; частина сервісів (booking, analytics endpoint, image host `r2.hyperbox.email`) — зовнішні й платні/власні.
- **Дизайн живе в приватних claude.ai артефактах** автора, не в репо; бренд/лендинг — в окремому репо `daedlock/hushbox-site`.
- **Qt 6 + C++ інструментарій** (cxx-qt, clang, sccache, Qt Quick/Multimedia) — важчий локальний setup і поставка на Windows/macOS, ніж Tauri/WebView.
- Немає мобільних застосунків (у Mailbird Next є iOS/Android).

---

## 2. Nuvora сьогодні: два стани

### 2.1 Electron/React-версія (`main`, `9660d53`, 2026-11-10)

- **Стек:** Electron + electron-vite, React 19 + TypeScript, better-sqlite3 (main process, WAL, foreign_keys), imapflow/nodemailer/mailparser, Vitest, ESLint+Prettier, electron-builder, Playwright e2e.
- **Обсяг:** `src/main` ~12,9 тис. рядків TS; 97 тестових файлів, ~1131 тест-кейс; 16 SQL-міграцій (`001_init … 016_remove_google_calendar_builtin`); `docs/architecture.md` — 900+ рядків нормативного опису.
- **Реалізовано (за кодом і CHANGELOG):**
  - **Акаунти:** Google OAuth2 (PKCE + loopback), Microsoft OAuth2 (msal-node), ручний IMAP/SMTP з автоконфігурацією, POP3 (XOAUTH2 / USER+PASS, ніколи не робить DELE, poll кожні 5 хв), SASL XOAUTH2, single-flight refresh токенів, секрети через `safeStorage`, автовизначення серверів.
  - **Sync:** початкова синхронізація з checkpoint-курсором і відновленням, інкрементальна CONDSTORE / QRESYNC VANISHED, IMAP IDLE з само-лікуванням, реконект/backoff, керування з'єднаннями, lazy-завантаження тіл, CID-картинки як data URI, вкладення на диск, threading (union-find за In-Reply-To/References/Message-ID + fallback за темою).
  - **Пошта:** єдина вхідна + smart lanes; папки (створення/перейменування/видалення), мітки Gmail, прапорці/зірки, повнотекстовий пошук FTS5 з фільтрами (акаунт/папка/дата/вкладення) і attachment search, правила обробки, snooze, scheduled send, undo send 10 с, offline outbox, чернетки, reply/reply-all/forward, inline reply, quick reply, вкладення з диска, підписи HTML, переміщення між папками й **між акаунтами** (copy-then-delete), друк, експорт `.eml`, мультивікно, відкриття листа в окремому вікні.
  - **Контакти:** контакти, групи, автопідбір адрес, імпорт `.vcf`.
  - **Календар:** локальне сховище подій, day/week/month, ручний iCal-парсер (RFC 5545 subset: DATE/UTC/TZID/floating, DST-коректність), імпорт `.ics`, RSVP, нагадування, читання Google Calendar (read-only) і Google Drive вкладень (експорт Google Docs/Sheets).
  - **Інтеграції:** вбудовані веб-застосунки в ізольованих `WebContentsView` (окремий persistent partition, sandbox, без preload, default-deny, тільки https, без камери/мікрофона), каталог (Slack, Telegram, WhatsApp, Asana, Todoist, Trello) + custom integrations.
  - **AI:** власний провайдер через env (`AI_PROVIDER` anthropic/openai/openrouter): summarize thread, draft reply, tone (neutral/formal/casual/friendly/concise), continue; ключ у main, у renderer не потрапляє.
  - **Приватність:** CSP, sandbox iframe для HTML-листів, блокування скриптів/віддалених зображень, детект трекінг-пікселів, Privacy Hub (пам'ять дозволу на лист, «завжди для відправника»), Speed Reader.
  - **Інше:** імпорт `.eml`/`.mbox`/`.vcf`, експорт `.eml`, бекап/відновлення з staging на наступному запуску, трей + close-to-tray, темна/світла тема, Help, user guide, E2E Playwright.
- **Відомі прогалини (open issues):** Exchange/EWS (#92), Yahoo OAuth (#23), email tracking (#53, свідомо не робити), i18n + spellcheck (#57), темна/світла теми — залишок (#56), a11y (#96), авто-оновлення (#60), code signing (#61), онбординг-гайд (#63), документація (#64), beta (#65), фінальні баги (#66), реліз v1.0 (#67), перевірка imapflow 2/nodemailer 10 (#272).
- **Технічний борг/нюанси:** у `electron-builder.yml` досі `appId: ai.plune.mailbird`, `productName: Mailbird`, `executableName: mailbird`; БД — `mailbird.db`; старий бренд у нотатках; README містить «All rights reserved».

### 2.2 Гілка `feat/rust-migration` (`dd854fe`, 2026-12-19, клон `nuvora-rust`)

40 комітів поверх `main`, 49 змінених файлів (+11 072 / −32). Rust-код ~4 036 рядків разом із тестами й Tauri-шеллом.

**Що вже є:**

- `rust/src/lib.rs` (478) — `nuvora-core`: `MailStore` на `rusqlite` (bundled), вбудовані 17 SQL-міграцій, `verify-schema`, читання сумісного офлайн-снапшоту read-only, Inbox-пагінація (cursor: date, id), пошук FTS5 з фільтрами (`SearchFilters`), plain-text читання, прапорці, локальні чернетки, move Inbox→Archive, rehearsal-акаунт (лише `.test` + 127.0.0.1), outbox-стан-машина з захистом від повторної відправки (`delivery_unknown`).
- `uid_sync.rs`, `receive_batch.rs`, `read_mail.rs`, `mime.rs` (mail-parser, feature `mime`), `imap_tls.rs` (rustls, feature `loopback-tls`), `onboarding.rs`, `outbox.rs` — безмережеві/loopback-перевірені вертикальні зрізи.
- Тести: `tests/loopback_imap.rs` (405), `tests/loopback_tls.rs` (76) — справжній disposable loopback IMAP + TLS, зміна епох UID, атомарність.
- `rust/desktop/` — Tauri 2.13 preview-застосунок (811 рядків `main.rs`), вантажить **оригінальний React-renderer** (`vite.rust.config.mjs`, `renderer-dist`), окремий preview-профіль, smoke на Windows.
- `docs/rust-migration.md` — чесний перелік: «what the rewrite must preserve», cutover sequence (5 кроків), обмеження.

**Чого ще немає (до реального паритету):**
реальний IMAP write (STORE/MOVE/APPEND/EXPUNGE), IDLE/інкрементальний sync/QRESYNC, SMTP-відправка й replay outbox, OAuth Google/Microsoft + keyring (заборонено копіювати safeStorage-блоб), POP3, повний MIME (HTML, вкладення, CID, санітизація HTML + пісочниця рендера), threading, rules/snooze/scheduled/undo send, контакти/групи/vCard, підписи, інтеграції (ізольовані WebView), календар/iCal/RSVP/нагадування, Google Calendar/Drive, AI, backup/restore, імпорт/експорт, трей/вікна/сповіщення, налаштування й міграція тем, пакування/оновлення/підпис, конверсія/міграція реальних Electron-профілів.

**Спостереження по коду гілки (що варто змінити при перезапуску):**

1. Однин crate `nuvora-core` з усім (store + IMAP + MIME + outbox + demo) — треба розбити на workspace-crates (як карта Hyperbox) до того, як код виросте.
2. `rust/desktop/src/main.rs` — 811 рядків в одному файлі; стан `Mutex<MailStore>` — синхронні блокування в async Tauri; для реального sync потрібен tokio + канали/actor.
3. Фічі `mime`/`loopback-tls` поки feature-gated лише для тестів; у продакшен-шляху залежності мають бути постійними.
4. Немає CI для Rust (`cargo fmt --check`, `clippy --all-targets -D warnings`, `cargo test`, кеш `Swatinem/rust-cache` / sccache).
5. Документ `docs/rust-migration.md` надто оптимістичний у формулюванні «Tauri host» — варто перейменувати в «preview host», поки немає реального sync.

### 2.3 Дизайн і сайт

- `AI-documents/nuvora/Nuvora Design System/` — 13 React-компонентів, 3 ui-kit'и (website: landing/privacy/roadmap; desktop-app: 8 екранів; mobile-app: 8 екранів), токени (`tokens/colors.css` тощо), Inter, brand-правила (blue/green основні, violet тільки для AI, orange для вкладень, red для алертів).
- `AI-documents/nuvora/design/` — концепти PNG + `nuvora_project_concept.md` (позиціонування «free, privacy-first email workspace», no ads, no tracking, local-first, open/open-core).
- У `web-site` окремого лендингу Nuvora немає — його треба створити з `ui_kits/website` (окрема задача OSS-етапу).

---

## 3. Порівняння з Mailbird Next (мета — повний паритет)

### 3.1 Факти про Mailbird (публічна сторінка та pricing, 2026-12-21)

- Free: **€0**, 1 акаунт, базова підтримка (knowledge base).
- Premium: **€2.46/user/міс** при річній оплаті (list €4.92) або **pay once €92.25/user** (list €369); 7 днів тріалу всіх фіч потім Free/Premium; додаток «Leave Me Alone» +€49.
- Платформи: Windows, macOS (Ventura+), окремо мобільні iOS/Android (Premium Mobile безкоштовно через 2027 станом на зараз).
- Фічі: єдина вхідна для Gmail/Outlook/iCloud/Yahoo/Proton/IMAP (+ Exchange у Premium), unlimited accounts (Premium), 45+ integrations & custom apps (side panel), unlimited email tracking (Premium), snooze/send later/undo send/snippets (частина Premium), search every account + attachment search, 9 тем / 5 layouts / light-dark / zoom, Privacy Hub (pixel tracker blocking, remote images), AI integration (MCP) Premium («bring your own» Claude/ChatGPT, write actions off by default), native calendar, native contacts, filters/rules, block senders, move mail between accounts, Exchange, mobile apps, VIP support.
- Заснована 2012 в Балі (Данія-засновники); юр. особа Mailbird Inc., Sacramento, CA.

### 3.2 Матриця паритету

Легенда: ✅ є, ⚠️ частково/є нюанс, ❌ немає.

| Фіча                                             | Mailbird Next             | Nuvora Electron                                                 | Nuvora Rust branch             | Hyperbox                                   | Пріоритет для Nuvora                                                        |
| ------------------------------------------------ | ------------------------- | --------------------------------------------------------------- | ------------------------------ | ------------------------------------------ | --------------------------------------------------------------------------- |
| Gmail / Outlook / iCloud / Yahoo / Proton / IMAP | ✅                        | ✅ OAuth Google/Microsoft + manual IMAP (+POP3); Yahoo ❌ (#23) | ⚠️ лише manual loopback-каркас | ✅ (+JMAP, Gmail API, Graph)               | P0/P1                                                                       |
| Exchange / EWS                                   | ✅ Premium                | ❌ (#92 backlog)                                                | ❌                             | ❌ (Graph для M365)                        | P2 (складно)                                                                |
| POP3                                             | ✅ (legacy)               | ✅                                                              | ❌                             | ❌                                         | P1 (зберегти)                                                               |
| Необмежено акаунтів                              | Premium                   | ✅ безкоштовно                                                  | ✅                             | ✅                                         | P0 (наша перевага)                                                          |
| Єдина вхідна / smart lanes                       | ✅                        | ✅                                                              | ✅ (базова пагінація)          | ✅                                         | P0                                                                          |
| Пошук по всіх акаунтах + вкладення               | ✅ (attachment — Premium) | ✅ FTS5 + attachment search                                     | ✅ FTS5 (вкладення — ні)       | ✅                                         | P0/P1                                                                       |
| Snooze / send later / undo send                  | ✅ (Premium)              | ✅ / ✅ / ✅ 10 с                                               | ❌                             | ✅ outbox + scheduled                      | P1                                                                          |
| Snippets / шаблони                               | ✅ (Premium)              | ❌ (є лише snippet як превʼю листа)                             | ❌                             | ✅ snippets                                | P1                                                                          |
| Кастомізація (теми/лeяути/zoom)                  | ✅ 9 тем, 5 layouts       | ⚠️ dark/light + tokens (#56)                                    | ⚠️ лише тема                   | ✅ 10 тем + system accent                  | P1                                                                          |
| Privacy Hub / блокування зображень/пікселів      | ✅                        | ✅ детект + блокування (#53/#54 закрыто)                        | ❌                             | ✅ (політика зображень)                    | P1 (при рендері)                                                            |
| Відстеження відкриттів (outbound tracking)       | ✅ Premium                | ❌ (є #53 — open)                                               | ❌                             | ❌                                         | **не робити** (суперечить позиціонуванню; тільки блокувати вхідний трекінг) |
| AI-асистент (summary/draft/tone)                 | ✅ MCP Premium            | ✅ власний провайдер (env)                                      | ❌                             | ✅ локальні агенти (Claude Code/Codex/ACP) | P1 (Rust)                                                                   |
| MCP-сервер для зовнішніх агентів                 | ✅ Premium                | ❌                                                              | ❌                             | ✅ (per-account access, undo, approval)    | P1/P2 — ключова відмінність                                                 |
| Нагадування: follow-up якщо немає відповіді      | ⚠️ (snooze/tracking)      | ⚠️ лише нагадування календаря                                   | ❌                             | ✅ Reminder (no reply yet)                 | P1                                                                          |
| Календар                                         | ✅ native Premium         | ⚠️ локальний + Google read-only; MS365/CalDAV ❌; RSVP/iCal ✅  | ❌                             | ✅ Google/MS365/CalDAV + booking           | P1 (Google/MS/CalDAV sync)                                                  |
| Контакти                                         | ✅ native Premium         | ⚠️ локальні + групи + vCard; синк провайдерів ❌                | ❌                             | ✅ + аватари                               | P1                                                                          |
| Правила/фільтри                                  | ✅ Premium                | ✅                                                              | ❌                             | ✅                                         | P1/P2                                                                       |
| Блок відправників                                | ✅ Premium                | ❌                                                              | ❌                             | ✅? (rules/fold)                           | P1                                                                          |
| Переміщення між акаунтами                        | ✅ Premium                | ✅ (copy-then-delete)                                           | ⚠️ лише Inbox→Archive локально | ✅ move/add_folder                         | P1                                                                          |
| 45+ інтеграцій / custom apps                     | ✅ Premium                | ⚠️ 6 вбудованих + custom (ізольовані WebView)                   | ❌                             | ❌ (немає embedded apps)                   | P2                                                                          |
| Мобільні застосунки                              | ✅ iOS/Android            | ❌                                                              | ❌                             | ❌                                         | P3 (окремий продукт)                                                        |
| Імпорт з інших клієнтів                          | ✅                        | ✅ .eml/.mbox/.vcf                                              | ❌                             | ✅ (migrate: акаунти інших клієнтів)       | P1/P2                                                                       |
| Backup / restore                                 | ❌(?)                     | ✅                                                              | ❌                             | ❓                                         | P1 зберегти                                                                 |
| Авто-оновлення / code signing                    | ✅                        | ❌ (#60/#61)                                                    | ❌                             | ✅                                         | P1 (OSS-реліз)                                                              |
| i18n / spellcheck / a11y                         | ✅(?) / ✅ / —            | ❌ (#57) / ❌ / ❌ (#96)                                        | ❌                             | ✅ spell (Hunspell), a11y                  | P1/P2                                                                       |
| Трей / сповіщення / мультивікно / друк / експорт | ✅                        | ✅                                                              | ❌                             | ✅                                         | P1                                                                          |
| Безкоштовний core                                | ⚠️ 1 акаунт               | ✅                                                              | ✅                             | ✅ GPL                                     | **наша перевага**                                                           |
| Ліцензія                                         | proprietary               | all rights reserved (треба змінити)                             | —                              | GPL-3.0-or-later                           | див. розділ 6                                                               |

### 3.3 Що взяти з нашого Electron-коду, а не переписувати з нуля

- **SQL-схему й міграції 001–016** — Rust-версія вже вбудовує їх; лишити як schema authority (документовано в `docs/rust-migration.md`).
- **`docs/architecture.md` і 97 тестових файлів** — виконувана специфікація поведінки; кожну фічу портувати разом з її тестами/фікстурами (як уже зроблено в `test/rust-mail-parity.test.ts`, `tests/loopback_imap.rs`).
- **React UI + дизайн-система** — працює на Tauri вже зараз (`vite.rust.config.mjs`), це найшвидший шлях до alpha для тестувальників.
- **Безпекові рішення:** sandboxed HTML, CSP, default-deny інтеграції, safeStorage-концепт (у Rust — keyring/OS credential store, не копіювати блоби).
- **Ідеї з `AI-documents/nuvora`:** smart lanes, Focus Center, command palette, Privacy Hub, no ads/no tracking — це наше позиціонування проти платного Mailbird.

---

## 4. Архітектурна ціль: «повністю Rust» — що це означає практично

### 4.1 Цільовий Cargo workspace (рекомендація)

```
crates/
  core/        # домен, профіль, команди (undo-кроки)
  store/       # SQLite (rusqlite bundled) + FTS5 + міграції (сумісні з 001–016)
  mime/        # RFC 5322/2045 парс і збірка, mail-parser, санітайзер HTML
  imap/        # IMAP read/write + IDLE + CONDSTORE/QRESYNC на rustls
  smtp/        # відправка + XOAUTH2/PLAIN
  pop3/        # зберегти наявний досвід (ніколи не DELE)
  gmail/       # Gmail REST (опційно, як у Hyperbox)
  graph/       # Microsoft Graph mail + calendar
  caldav/ ical/ calendar/
  auth/        # OAuth PKCE loopback (Google/MS), keyring
  providers/   # autoconfig / довідники провайдерів
  net/         # спільний HTTP: rustls, ліміти, backoff, без редіректів
  sync/        # tokio: initial/incremental/IDLE, action queue, outbox
  contacts/    # контакти/групи/vCard
  rules/       # правила, block senders
  mcp/         # stdio MCP-сервер, права per-account, activity log, undo
  ai/          # провайдери (OpenAI/Anthropic/OpenRouter) + локальні агенти/ACP
  tokens/      # дизайн-токени → теми, аудит контрасту
  conformance/ # фейки IMAP/SMTP/Gmail/Graph/CalDAV для тестів
apps/
  desktop/     # Tauri 2 (етап 1) з поточним React UI; пізніше — рішення про нативний UI
services/      # booking/аналітика (якщо потрібні) — окремо, opt-in
```

Правила (за уроками Hyperbox, але власним кодом):

- жодного Qt/UI у core-crates; core-crates компілюються й тестуються без GUI;
- недовірений вхід ніколи не панікує, не потрапляє в SQL/FTS/заголовки без екранування; є fuzz-подібні тести;
- мережа тільки rustls; без редіректів на інші хости; ніколи не логувати URL/токени/адреси в текстах помилок;
- destructive-операції (move/delete/expunge) мають тест «обірвано посередині / офлайн / рестарт / старий курсор»;
- контрактне значення не може означати двох речей (`None` = «не змінювати» чи «невідомо» — розділяти тип);
- кожен новий тест має бути спроможний впасти (зламай код — побач red);
- CI: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, окремі loopback-тести; кеш компіляції.

### 4.2 UI-стек: три варіанти

| Варіант                                              | Плюси                                                                                                                                                               | Мінуси                                                                                                                                       | Коли обирати                                             |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| **A. Tauri 2 + поточний React UI** (вже в preview)   | Максимальна швидкість до паритету; переиспользуємо дизайн-систему, 34 tsx-компоненти, тести; Rust-хост дає доступ до ОС/сховища; легкий інсталятор; крос-платформно | UI — WebView (системний браузерний рушій), не «no browser inside»; HTML листів у iframe (як зараз)                                           | **Етап 1 (зараз)** — alpha/beta, паритет із Mailbird     |
| **B. Qt 6 / QML через cxx-qt** (шлях Hyperbox)       | Доведено працює на 3 ОС; нативний UI; рендер листів litehtml на GPU без браузера; tray/меню/сповіщення з коробки                                                    | C++/Qt залежність і складний build; переписування всього UI в QML; ліцензія Qt (LGPLv3 — динамічне лінкування або комерційна)                | Етап 2, якщо «без браузера» — обов'язкова вимога         |
| **C. Чистий Rust UI** (Slint / iced / GPUI / Dioxus) | Без C++ і без WebView; єдиний інструментарій; Slint — LGPL/комерційна, iced — MIT                                                                                   | Менша екосистема, немає готового HTML-рушія для листів; доведеться будувати рендер (litehtml BSD-3 теж C++, або власний/`blitz`/`rasterize`) | Ризиковано для старту; розглядати після стабільного ядра |

**Рекомендація:** рухатись **A → (рішення) B/C**. Ядро й контракти не залежать від UI-вибору, тому воно робиться першим у будь-якому разі. Для рендера листів можна одразу закласти власний Rust-шар `render` (санітизація + plain/HTML), а на етапі 2 замінити iframe/WebView-рендер на litehtml (BSD-3, upstream) або власний лейаут.

---

## 5. План міграції на Rust (фази та задачі для агентів)

### Фаза 0 — Рішення й гігієна (1–2 тижні)

- [ ] Ухвалити ліцензію (розділ 6) + додати `LICENSE`, `NOTICE` (якщо потрібно), `CLA`/DCO, оновити README (секція License, Contributors, Donations).
- [ ] Перейменувати ідентичність: `electron-builder.yml` (`appId`, `productName`, `executableName`), `mailbird.db` → `nuvora.db` з міграцією існуючих профілів, keyring-сервіс, назви в документації. (До першого публічного релізу!)
- [ ] Почистити git-дерево від артефактів: `app-screenshots/`, `design-screenshots/`, `test-screenshots/`, `docs/Nuvora-design/` (бандл дизайн-системи), `docs/Nuvora.zip`, скрипти-знімки екрана в корені; додати в `.gitignore` що лишилось.
- [ ] Скан історії на секрети (gitleaks/trufflehog) і перевірка `.env`/токенів; рішення про clean history (розділ 8).
- [ ] CI: додати Rust job (fmt/clippy/test на ubuntu/windows), кеш; зберегти Electron job до виводу з експлуатації.

### Фаза 1 — Rust MVP для щоденного користування (4–6 тижнів)

Задачі (кожна = окремий PR + тести):

1. **Workspace:** розкласти `rust/src` на `crates/{core,store,mime,imap,smtp,auth,providers,net,sync}`; перенести вбудовані міграції, `verify-schema` тест.
2. **Keyring:** абстракція секретів (OS credential store: Windows Credential Manager, macOS Keychain, libsecret/Secret Service), заборонити plaintext-fallback; тест на відсутність секретів у логах/БД.
3. **OAuth Google + Microsoft:** PKCE + loopback HTTP (як в Electron), refresh single-flight, збереження токенів у keyring, re-auth flow; тести на fake OAuth server.
4. **IMAP повний:** LOGIN/XOAUTH2, LIST/SELECT/STATUS, FETCH envelope/body, STORE flags, MOVE/COPY, APPEND (чернетки), IDLE, CONDSTORE/QRESYNC, відновлення після обриву; loopback-фейк-сервер + тести на перерваний move/delete.
5. **SMTP:** XOAUTH2/PLAIN, multipart/MIME збірка (mail-parser / власна), вкладення, reply-all/forward, чернетки; підключити до наявної outbox-стан-машини (`pending → sending → accepted / delivery_unknown`); тести crash-між-кроками.
6. **MIME + HTML безпека:** повний парс (HTML/plain/вкладення/CID), санітайзер, sandbox-рендер HTML у WebView/iframe з CSP (як зараз), блокування віддалених зображень і трекінг-пікселів.
7. **Sync-менеджер:** tokio-цикли per-account, черга, cancel, backoff, прогрес-події до UI; інкрементальний sync, threading (union-find), FTS оновлення.
8. **Tauri-хост:** замінити preview-міст на реальний (команди/події зберігають контракт `NuvoraApi`/IPC), підключити React UI до Rust без Electron; міграція тем/налаштувань (без копіювання safeStorage — re-auth, як у документі).
9. **Пакування alpha:** Windows/MSI/NSIS або Tauri bundler, macOS dmg, Linux AppImage; авто-оновлення (Tauri updater); підпис пізніше.

**Критерій виходу:** тестувальник додає Gmail/Outlook/IMAP-акаунт, бачить пошту, читає HTML, відповідає, отримує push, робить search/snooze/rules/signature — на Rust-застосунку, без Electron.

### Фаза 2 — Паритет із нашим Electron + ключові фічі Mailbird (4–8 тижнів)

- POP3 sync; календар (локальний + iCal/RSVP + нагадування) у Rust; Google Calendar/Drive; Microsoft 365 calendar (Graph); CalDAV.
- Контакти/групи/vCard + автопідбір; синк контактів Google People API (за згодою).
- Rules, block senders, snooze, scheduled send, undo send, snippets/templates.
- Імпорт `.eml`/`.mbox`/`.vcf`, експорт `.eml`, backup/restore, друк, мультивікно, трей/сповіщення.
- Інтеграції: ізольовані веб-панелі (Tauri child webview / окремий контекст) або список застосунків; custom integrations.
- AI: провайдери (OpenAI/Anthropic/OpenRouter) summary/draft/tone/continue; **MCP-сервер** (stdio) з правами per-account, activity log, undo, approval для відправки/RSVP; опційно локальні агенти (Claude Code/Codex/ACP) для задач «розбери пошту, зроби дайджест, нагадай, якщо немає відповіді».
- Нагадування «немає відповіді» / follow-up (у стилі Hyperbox Reminder), smart lanes/Focus Center з дизайн-системи.

### Фаза 3 — Повний паритет із Mailbird + Enterprise (6+ тижнів)

- Exchange/EWS (або Microsoft Graph як заміна для M365 — спочатку Graph, EWS для on-prem за потреби).
- Синхронізація календаря Microsoft 365 і контактів, запрошення/RSVP назовні.
- 45+ інтеграцій/каталог; mobile companion — окремий проєкт (Tauri mobile / RN), не блокус desktop.
- i18n (en/uk + інші), spellcheck (Hunspell як у Hyperbox), a11y-аудит, теми/лейаути.
- Авто-оновлення, code signing (Windows Authenticode, Apple notarization), інсталятори всіх ОС, релізний процес.
- **Enterprise Edition (платна ліцензія):** SSO/SAML/OIDC, централізовані політики (DLP, правила, заборона зовнішніх інтеграцій), аудит-лог, shared mailboxes/team-розгортання, керування ліцензіями, SLA/підтримка, кастомні AI-провайдери/аудит AI-викликів.
- **Рішення про нативний UI/рендер** (Qt/QML або Rust-UI) — окремий ADR після метрик продуктивності/memory Tauri-версії.

---

## 6. Ліцензія та «open source»: головна розвилка

> Не юридична консультація. Перед публікацією варто показати обрану ліцензію й CLA IP-юристу.

### 6.1 Чому «open source + платно для компаній» — суперечність

- OSI Open Source Definition, п. 5–6: ліцензія не може дискримінувати осіб/групи чи сфери діяльності (commercial use дозволено). GPL-3.0 явно дозволяє комерційне використання й перепродаж.
- Тому модель «безкоштовно для людей, платно для будь-якої компанії» — це **source-available / fair source / dual-license**, а не OSI open source. Маркетинг має це коректно називати (напр., «source-available, free for personal use»), інакше спільнота/дистрибутиви/корпорації будуть роздратовані.
- **Hyperbox під GPL-3.0-or-later:** будь-який код/QML/тести/комментарі/патчі litehtml з нього можна використати тільки в проєкті під GPL-3.0-or-later. Це виключає «paid enterprise» обмеження (GPL не забороняє компаніям користуватись безкоштовно) і виключає суміщення з PolyForm/BSL. Єдиний шлях взяти GPL-код — стати GPL-3.0 проєктом; тоді монетизація — тільки через підтримку/хостинг/додаткові сервіси/бренд (не через заборону комерційного використання).
- Виняток: вільні залежності під MIT/Apache-2.0/BSD-3/ISC (rusqlite, rustls, mail-parser, tokio, litehtml upstream BSD-3, tauri MIT/Apache-2.0) можна брати за їхніми ліцензіями. Qt 6 — LGPLv3 (динамічне лінкування, повідомлення про ліцензію) або комерційна.

### 6.2 Варіанти ліцензійної моделі

| Модель                                                                 | Суть                                                                                                                                                                    | «Людям безкоштовно» | «Компанії платять»                                                                      | OSS-статус                              | Мінуси                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. PolyForm Noncommercial 1.0.0**                                    | Source-available; безкоштовно для noncommercial (особисте, хобі, дослідження, благодійність); будь-яке комерційне — за окремою комерційною ліцензією                    | ✅                  | ✅ (потрібна купівля/ліцензія)                                                          | ❌ (не OSI)                             | Не «open source»; частина спільноти/дистрибутивів відмовляється; треба CLA; юр. супровід                                                                                                                                          |
| **B. BSL 1.1 (Business Source License)**                               | Source-available; Additional Use Grant (напр., безкоштовно для фізосіб/малих команд ≤N), комерційне — платне; через 3–4 роки автоматично конвертується в Apache-2.0/MIT | ✅                  | ✅                                                                                      | ❌ поки діє обмеження; з часом стає OSS | Складніше формулювати grant; компанії можуть просто чекати конверсії                                                                                                                                                              |
| **C. FSL-1.1-MIT (Functional Source License, Sentry)**                 | Source-available; безкоштовно для всіх, крім конкуруючих продуктів/сервісів; через 2 роки → MIT                                                                         | ✅                  | ❌ (компанії можуть користуватись безкоштовно, якщо не конкурують)                      | ❌ поки діє обмеження; з часом OSS      | Не змушує компанії платити; гарний компроміс для «adoption + справедливість»                                                                                                                                                      |
| **D. AGPL-3.0-or-later + комерційна (dual)**                           | Справжній OSS; комерційна ліцензія для тих, хто не хоче/не може виконувати AGPL (закриті продукти, SaaS-інтеграція)                                                     | ✅                  | ⚠️ лише ті, кому AGPL не підходить (більшість компаній просто користуються безкоштовно) | ✅                                      | Не дає прямого «платять усі компанії»; треба CLA від контриб'юторів; GPL-сумісність із Hyperbox (можна брати GPL-код? GPL-3.0 і AGPL-3.0 — сумісні в один бік: GPL→AGPL ok для combined? обережно, краще не змішувати без юриста) |
| **E. Open-core: core MIT/Apache/GPL + Enterprise Edition proprietary** | Ядро — справжній OSS; платні Enterprise-фічі/SLA/бренд                                                                                                                  | ✅                  | ✅ (Enterprise-фічі + підтримка)                                                        | ✅ для core                             | Треба чітко межувати codebases; конкуренти можуть форкнути core; потрібен CLA                                                                                                                                                     |
| **F. GPL-3.0-or-later (як Hyperbox)**                                  | Справжній OSS, можна брати GPL-код Hyperbox (за сумісності)                                                                                                             | ✅                  | ❌ (GPL дозволяє безкоштовне комерційне використання)                                   | ✅                                      | Не відповідає бізнес-цілі «платно для компаній»                                                                                                                                                                                   |

**Рекомендація (залежно від пріоритету):**

- Якщо головне — _«людям безкоштовно, будь-яка компанія платить»_ → **A (PolyForm Noncommercial 1.0.0)** або **B (BSL 1.1 з Additional Use Grant)**, з **CLA** (CLA Assistant) і публічною сторінкою «Commercial license / Enterprise». Це не OSI open source — так і казати: «source-available, free for personal use».
- Якщо головне — _справжній open source і спільнота контриб'юторів_ → **E (open-core)** або **D (AGPL + commercial dual)**. Тоді забути про «змусити компанії платити» — монетизація через Enterprise-фічі/підтримку/хостинг.
- **Не змішувати:** якщо обрано A/B/C/E (не GPL-сумісну) — жодного рядка з Hyperbox (GPL) у codebase; тільки ідеї, RFC, власна реалізація. Завести `docs/provenance.md` (звідки взяті знання, хто писав код) і не копіювати навіть коментарі/назви змінних 1:1.
- **CLA обов'язковий** для будь-якої dual-license/комерційної моделі (інакше не зможете переліцензувати внески). Мінімум — DCO + CLA для значних внесків; для `PolyForm`/`BSL` — CLA з правом переліцензування.
- Перевірити сумісність усіх залежностей (cargo-deny / `cargo license`) із обраною ліцензією; окремо Qt (LGPL — динамічне лінкування + повідомлення) і litehtml (BSD-3 — зберегти copyright).

---

## 7. Донати та платний Enterprise: як приймати гроші з усього світу з України

> Перевірено на 2026-12-21; умови платформ змінюються — перед відкриттям рахунку звірити з офіційними сторінками. Податкові/валютні нюанси — з бухгалтером (ФОП 3 група тощо).

### 7.1 Донати (приймають оплату з-за кордону → виплата в Україну)

| Платформа                                                      | Чи приймає донати зі світу                                                                    | Виплата в Україну                                                                                    | Комісії (орієнтовно)                                                                                              | Примітки                                                                                                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **GitHub Sponsors**                                            | ✅ будь-хто може спонсорувати; Ukraine у списку payout-країн                                  | ✅ Stripe Connect / банківський переказ (перевірити регіон)                                          | GitHub 0% для індивідуальних спонсорств (комісії платіжних систем на стороні спонсора); організаціям — перевірити | Найкраще для OSS-аудиторії: кнопка Sponsor у README через `.github/FUNDING.yml`; організація `plune-ai` або особистий акаунт-мейнтейнер     |
| **Open Collective + Open Source Collective (фіскальний хост)** | ✅ карти, PayPal, з будь-якої країни                                                          | ✅ PayPal або банківський переказ через Wise (Україна підтримується Wise)                            | ~10% host fee + платіжні ~3–5% (перевірити актуальне)                                                             | Прозорий публічний бюджет, рахунки для команди; Open Source Collective приймає саме OSS-проєкти; юридична особа-хост бере на себе комплаєнс |
| **Donatello (donatello.to, Україна, Львів)**                   | ✅ Visa/Mastercard/Apple Pay/Google Pay з більшості країн; є **crypto через Whitepay (USDT)** | ✅ на українські картки / рахунок ФОП                                                                | залежить від рівня акаунта: ~2–5% платформи + еквайринг (уточнити)                                                | Найпростіший локальний старт; добре працює з укр. аудиторією та картками з-за кордону; підтримує підписки                                   |
| **Прямі крипто-гаманці** (USDT TRC20/TON, BTC, ETH)            | ✅                                                                                            | ✅ (обмін/вивід у UA)                                                                                | мережеві комісії                                                                                                  | Додати QR/адресу на сайт і в README; врахувати податки; ripple-ризик фейкових адрес — тільки офіційні сторінки                              |
| **PayPal (UA)**                                                | ⚠️ обмежено: особисті перекази receive працюють частково, бізнес/масовий прийом — ненадійно   | ⚠️                                                                                                   | —                                                                                                                 | Не робити основним каналом; можна як додатковий після тесту                                                                                 |
| **Liberapay**                                                  | ✅ (Stripe/PayPal)                                                                            | ❌/⚠️ залежить від Stripe/PayPal для України                                                         | —                                                                                                                 | Stripe в Україні офіційно не підключити → не основний                                                                                       |
| **Ko-fi / Buy Me a Coffee / Patreon**                          | ✅ як платформи                                                                               | ❌/⚠️ payout залежить від Stripe/PayPal/Payoneer; BMC за відкритими даними виключає Україну з payout | —                                                                                                                 | Не рекомендувати без підтвердженого тестового payout                                                                                        |

**Рекомендований набір:**

1. **GitHub Sponsors** (кнопка в репо; `.github/FUNDING.yml` з `github: [plune-ai]` або мейнтейнером) — для розробницької аудиторії.
2. **Open Collective / Open Source Collective** — для прозорих колективних донатів із будь-якої країни карткою; виплати через Wise.
3. **Donatello** (картки світу + Whitepay crypto + локальні картки) — проста сторінка «Support Nuvora», українська команда.
4. **Крипто-гаманці** — додатково, у README/сайті.
5. Усі кнопки — на лендингу Nuvora (створити `web-site` сторінку), у README, у застосунку (Help → Support) і в GitHub repo sidebar.

### 7.2 Продаж Enterprise-ліцензій (компаніям)

- Потрібна юридична особа (ФОП 3 група в Україні) + рахунок; для карткових міжнародних продажів — **Merchant of Record**: Paddle, FastSpring, Polar, Lemon Squeezy (усі беруть на себе VAT/податки; перевірити, чи приймають ФОП/Україну на момент реєстрації). Якщо ні — варіант із US LLC (Stripe Atlas) + Stripe, але це податкові ускладнення (CFC-звітність в Україні) — тільки з консультантом.
- Ліцензійний ключ / перевірка активації для Enterprise (офлайн-ключ з підписом, без обов'язкового фонового phone-home — щоб не ламати local-first/приватність).
- Публічний прайс і FAQ: «безкоштовно для особистого використання; компанії — від $X/користувач/міс або lifetime / підтримка».

---

## 8. Репозиторій, історія та задачі: що зробити

### 8.1 Стан зараз

- `plune-ai/nuvora` — **private**, `license: null`, 152 коміти, 413 відстежуваних файлів, `main` від 2026-11-10. Гілка `feat/rust-migration` — окремий клон `nuvora-rust` (40 комітів, 2026-12-19).
- У git-дереві лежать:
  - `app-screenshots/` (6 PNG), `design-screenshots/` (5 PNG), `test-screenshots/` (HTML+PNG+CSS) — скріншоти розробки;
  - `docs/Nuvora-design/` (~497 КБ HTML/JS/CSS бандл дизайн-системи) і `docs/Nuvora.zip` (~100 КБ) — дубль `AI-documents/nuvora/Nuvora Design System.zip`;
  - у робочій теці ще є `ci-fail.log`, `screenshot_*.py/js`, `shot_one.py`, `seed_calendar.py`, `check_playwright.js` (перевірити `git ls-files`, перш ніж видаляти);
  - старі назви: `electron-builder.yml` → `appId: ai.plune.mailbird`, `productName: Mailbird`, `executableName: mailbird`; `src/main/db/index.ts`, `restore.ts` → `DB_FILENAME = 'mailbird.db'`; README: «All rights reserved. A license has not been chosen yet».
- Задачі: 6 епіків фаз 0–5 (#1–#6) і ~20 відкритих issue; більшість задач фаз 1–3 вже закриті (Electron-реалізація), відкриті переважно хвіст фаз 4–5 + backlog (#23, #92, #96, #57, #56, #53, #58, #60, #61, #63, #64, #65, #66, #67, #272).

### 8.2 Чистити історію? — Так, зараз найдешевший момент

Оскільки репо приватне й ніхто (крім команди/агентів) його не клонував, **рекомендується нова чиста історія**:

1. Зробити повний інвентар і сканування секретів у всій історії (`gitleaks detect --source . --log-opts=--all`), перевірити, що `.env`/токени ніде не світились у комітах/гілках (включно з видаленими гілками й `docs/`).
2. Зберегти старий репозиторій як приватний архів (напр., тег/окреме архівне репо `nuvora-archive`), щоб не втратити повну історію й старі issues.
3. Прибрати сміття (8.1), вирішити долю `docs/Nuvora-design/` (перенести в `AI-documents` або `design/` як джерело, не бандл), виправити бренд `mailbird` → `nuvora` (з міграцією даних).
4. Створити orphan-коміт: `git checkout --orphan clean-main`, один охайний initial commit (або кілька логічних: `chore: scaffold`, `feat: electron app`, `docs: …`), стару гілку лишити в архіві.
5. Створити/перейменувати публічний репо, увімкнути branch protection (main), обов'язкові CI-checks, Dependabot (уже є), issue/PR шаблони (уже є в `.github/ISSUE_TEMPLATE/` — оновити під OSS і додати англійські), `CODE_OF_CONDUCT.md`, `SECURITY.md`, `CONTRIBUTING.md` (оновити під Rust+Electron етап і публічний процес), `.github/FUNDING.yml`.
6. **Не робити force-push у публічний репо** й не переписувати історію після відкриття — тільки до.

### 8.3 Доля поточних задач і нова структура епіків

Старі епіки фаз 0–5 (#1–#6) відповідають Electron-розробці; після рішення про Rust-перезапуск їх варто **закрити з посиланням на нові епіки** (не видаляти — це історія). Задачі, які лишаються актуальними, переносити в нову структуру:

| Старе                                                                                                 | Дія                                                                                                             |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| #1–#5 (фази 0–4)                                                                                      | Закрити як superseded; рішення/фічі перенести в нові епіки                                                      |
| #6 (фаза 5 — реліз)                                                                                   | Розділити: частина → OSS Release/N1, частина → Parity                                                           |
| #23 Yahoo OAuth                                                                                       | Перенести в Parity backlog (P2)                                                                                 |
| #92 Exchange/EWS                                                                                      | Перенести в Parity (P2; спочатку Microsoft Graph)                                                               |
| #96 a11y, #57 i18n+spell, #56 темна тема (залишок)                                                    | Перенести в «UX/Polиш» новий епік                                                                               |
| #53 email tracking                                                                                    | Закрити як «wontfix — суперечить privacy positioning» (або перенести в backlog з позначкою, якщо оператор хоче) |
| #58 оптимізація                                                                                       | Переформатувати в Rust-бенчмарки (після MVP)                                                                    |
| #60 авто-оновлення, #61 code signing, #63 onboarding, #64 docs, #65 beta, #66 фінальні баги, #67 v1.0 | Перенести в новий епік «OSS Release v1.0»                                                                       |
| #272 dep verify (imapflow/nodemailer)                                                                 | Закрити (актуально лише поки живе Electron)                                                                     |

**Нові епіки (пропозиція назв і задач для агентів):**

- **E1 · Rust core foundation** — workspace crates, store/migrations, keyring, OAuth Google/MS, IMAP read/write/IDLE/incremental, SMTP+outbox replay, MIME+HTML safety, sync manager, loopback/conformance tests.
- **E2 · Desktop host (Tauri + React UI)** — real bridge, settings/theme migration, packaging, auto-update, tray/notifications/multiwindow, migration from Electron profile (re-auth).
- **E3 · Mailbird parity** — POP3, calendar (local/iCal/RSVP + Google/MS/CalDAV sync), contacts, rules, block senders, snooze/scheduled/undo, snippets/templates, import/export, backup/restore, integrations catalog, i18n/spell/a11y, Exchange/Graph, (mobile — окремо).
- **E4 · AI & MCP agents** — AI provider layer, summary/draft/tone/continue, MCP server (stdio, per-account access, undo, approvals, activity log), local agent backends (Claude Code/Codex/ACP), digest/reminders/follow-up.
- **E5 · Open-source readiness** — ліцензія+LIA/CLA, clean history, README/CONTRIBUTING/CoC/SECURITY, templates, FUNDING.yml, CI (Rust+Electron), release pipeline, landing site (з `ui_kits/website`), user docs, good-first-issues, governance/roadmap.
- **E6 · Enterprise edition** — комерційна ліцензія/key activation, SSO/SAML, admin policies, audit log, shared mailboxes, priority support, pricing page (MoR).
- **E7 · Native UI & renderer decision** — ADR + spike: Qt/QML vs Slint vs продовжити Tauri; litehtml upstream або власний HTML-лейаут; профілювання пам'яті/швидкості.

### 8.4 Що зробити для open-source спільноти (щоб люди могли робити коміти)

- `LICENSE` (обрана), `CLA` або DCO (CLA Assistant GitHub App), `CONTRIBUTING.md` (актуальні вимоги: Rust 1.89+/Node 22, `cargo fmt/clippy/test`, як підняти Tauri; process: issue → branch → PR, Conventional Commits, CHANGELOG), `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), `SECURITY.md` (приватний канал для вразливостей), `GOVERNANCE.md` (хто мейнтейнери, як стають мейнтейнерами), `ROADMAP.md` (публічний, з E1–E7).
- Мітки: `good first issue`, `help wanted`, `area/rust-core`, `area/ui`, `area/docs`, `priority/*`, `type/bug|feature|chore`, `legacy-electron`.
- GitHub Discussions увімкнути для ідей; issue форми (bug/feature) двома мовами або англійською (міжнародна аудиторія) + українською.
- Стабілізувати CI: Rust matrix ubuntu/windows/macos, кеш, `cargo deny check licenses/bans`, Electron legacy job; PR template з чеклістом тестів.
- README з GIF/скріншотами Nuvora (не Mailbird), порівнянням (Nuvora vs Mailbird vs Hyperbox — обережно, без наклепів), бейджами (license, CI, platform), секцією Donate.

---

## 9. Конкретні проблеми в поточному коді/репо, які варто виправити (навіть до перезапуску)

1. **README → License:** замінити «All rights reserved…» на обрану ліцензію + пояснення «free for personal use / commercial license».
2. **Бренд:** `electron-builder.yml` (appId/productName/executableName), `mailbird.db`, згадки «mailbird» у документації/нотатках. План: перейменувати `appId` на `ai.plune.nuvora`, `productName: Nuvora`, `DB_FILENAME = 'nuvora.db'`; у міграції — відкривати старий `mailbird.db` і переносити/копіювати в `nuvora.db` (не ламати існуючих користувачів); keyring-сервіс і userData теж перевірити.
3. **Сміття в git:** прибрати screenshots/design-bundles/zip (розділ 8.1); у корені робочої теки — логи/скрипти знімків.
4. **Rust-гілка:**
   - Розбити `nuvora-core` на crates; `rust/desktop/src/main.rs` (811 рядків) — на модулі (commands/state/window).
   - Замінити `Mutex<MailStore>` на actor/канал або `tokio::sync` з окремим writer-потоком.
   - Додати Rust CI і `cargo deny`/`cargo audit`.
   - `mime`/`loopback-tls` features прибрати з продакшен-шляху (loopback-tls лишити тільки для тестів).
   - Онбординг/акаунт-репетиція: явно назвати `preview` і не змішувати з прод-сховищем (уже зроблено — зберегти).
   - Документ `docs/rust-migration.md` — оновити після рішення про workspace і цілі етапу 1.
5. **AI-провайдери Nuvora:** зараз ключі через env (`AI_PROVIDER`…) — для open-source зручніше налаштування в UI зі зберіганням у keyring; додати OpenAI-сумісні base URL (OpenRouter, локальні Ollama/LM Studio).
6. **Тести:** 97 файлів/1131 кейс — добре; після Rust-перезапуску не втратити їх як специфікацію: портувати разом із фічами, в ідеалі зберегти parity-тести (як `test/rust-mail-parity.test.ts`).
7. **Документація:** `AI-documents/nuvora/ROADMAP.md`/`ARCHITECTURE.md` застаріли (описи 111 файлів/947 тестів, стара дата 02.08.2026) — оновити або позначити «historical, Electron v1» і написати новий ROADMAP під E1–E7.
8. **`docs/Nuvora-design/` і `docs/Nuvora.zip`:** дублюють `AI-documents/nuvora/Nuvora Design System` — лишити одне джерело істини (краще `AI-documents` або окремий приватний design repo; у публічному — тільки токени/скріншоти під ліцензією).

---

## 10. Рішення, які потрібні від оператора (щоб стартувати)

1. **Ліцензія:** A (PolyForm Noncommercial) / B (BSL) / D (AGPL+commercial) / E (open-core) / інше? Від цього залежить, чи можна взагалі дивитись у бік GPL-коду Hyperbox (за A/B/C/E — тільки clean-room; за F/GPL — можна брати GPL-код і адаптувати).
2. **UI-стратегія:** залишаємось на Tauri+React як основний UI (швидко, але WebView) чи пізніше переходимо на Qt/QML/Slint («без браузера»)? Рекомендація: зараз Tauri+React; окремий ADR на нативний рендер листів після Rust-MVP.
3. **Чи видаляємо стару Electron-реалізацію** після Rust-паритету (чи лишаємо як fallback на кілька релізів)? Рекомендація: паралельно до beta, потім прибрати.
4. **Трекінг відкриттів (#53):** закрити як wontfix (privacy-first) чи робити? Рекомендація: wontfix; натомість блокування трекерів + Privacy Hub.
5. **Донати:** який набір каналів стартує (GitHub Sponsors org vs особистий, Open Collective, Donatello, крипто)? Хто відкриває рахунки/ФОП.
6. **Історія:** погоджуємо clean orphan history + приватний архів старого репо (рекомендовано) чи зберігаємо історію як є?
7. **Назва репо/бренду:** `nuvora` / `plune-ai/nuvora`, appId `ai.plune.nuvora`; перейменування даних користувачів — зараз (до першого публічного релізу).

---

## 10а. Рішення оператора (2026-12-21) — прийнято

- **Ліцензія: GPL-3.0-or-later** (ADR 0009). Nuvora безкоштовна й вільна для всіх, включно з компаніями; платного ліцензійного тарифу немає. Донати — добровільні, через **Donatello**.
- **Наслідок для Hyperbox:** його GPL-3.0-or-later код тепер можна легально перевикористовувати/адаптувати за умови збереження copyright-повідомлень, GPL-3.0-or-later для всього твору й публікації джерел. Ідеї/архітектура були доступні й раніше; тепер з'явилася опція прямої адаптації crates (store/imap/sync/mime/mcp/ai/ical/caldav/graph тощо) — рішення «адаптувати vs clean-room» винести в spike (задача E1).
- **Назва продукту: Nuvora.** Виконується перейменування ідентичності (`ai.plune.mailbird` → `ai.plune.nuvora`, `Mailbird` → `Nuvora`, `mailbird` → `nuvora`, `mailbird.db` → `nuvora.db` з прозорою міграцією старих профілів).
- **Задачі перебудовано** на GitHub: нові епіки E1–E6 (Rust core, Desktop host, Mailbird parity, AI & MCP, OSS readiness & release, Native UI & renderer), старі епіки фаз 0–5 закрито як superseded.
- **Початок робіт:** PR #330 (foundation: LICENSE, ADR 0009, README, бренд Nuvora, міграція БД).

## 11. Додаток: використані джерела

- Hyperbox: GitHub API (`api.github.com/repos/daedlock/hyperbox`), `README.md`, `CONTEXT.md`, `CLAUDE.md`, `Cargo.toml`, `crates/*/Cargo.toml`, `docs/adr/0001,0006,0013,0022,0023,0024,0027,0028,0029`, `CONTRIBUTING.md`, `LICENSE` (клон `aaabd17`, 2026-12-21).
- Nuvora: локальні чекаути `nuvora` (`9660d53`), `nuvora-rust` (`dd854fe`, гілка `feat/rust-migration`), `docs/architecture.md`, `docs/user-guide.md`, `CHANGELOG.md`, `docs/rust-migration.md`, `package.json`, `electron-builder.yml`, `git ls-files`, `gh issue list`/`gh api repos/plune-ai/nuvora`.
- Дизайн: `AI-documents/nuvora/design/nuvora_project_concept.md`, `AI-documents/nuvora/Nuvora Design System/readme.md`, `AI-documents/nuvora/{ARCHITECTURE,ROADMAP,CHANGELOG}.md`.
- Mailbird: `https://www.getmailbird.com/`, `https://www.getmailbird.com/pricing/`, Wikipedia/Press про заснування 2012 у Балі (Данія-засновники, Mailbird Inc., Sacramento, CA).
- Донати: GitHub Docs «About GitHub Sponsors», GetPaidAtlas «GitHub Sponsors (receiving): supported seller countries (2026)» (Ukraine у списку), Open Collective / Open Source Collective docs (payouts через PayPal/Wise), Donatello (`donatello.to/business/partners`, Whitepay/Dontello crypto), Liberapay payment processors docs (Stripe/PayPal), довідкові огляди про обмеження Buy Me a Coffee/Ko-fi/Stripe для України (2026).
