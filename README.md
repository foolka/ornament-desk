# Ornament Desk

[Windows x64 · Downloads](https://github.com/foolka/ornament-desk/releases/latest)

## Русский

Зритель тратит баллы канала, и на новогодней ветке появляется шар с его аватаркой. Последние 20 шаров остаются между эфирами. Если нет аватарки, на шаре будет первая буква имени. Для работы не нужен Горшок.

1. Установите программу или распакуйте ZIP и откройте `OrnamentDesk.exe`. На вкладке «Ветка» настройте высоту хвои (20–120 пикселей), размер шаров и длину подвесов. Ветку и бант можно заменить и сбросить по отдельности (PNG, WebP или JPEG до 12 МБ). Для ветки подойдёт прозрачный PNG 1920 × 240 или короткий фрагмент, например 480 × 39. Программа игнорирует прозрачные поля, сохраняет пропорции и зеркально повторяет короткий фрагмент. Бант: 152 × 106.
2. На вкладке «Источник OBS» скопируйте личный URL, добавьте в OBS источник «Браузер» 1920 × 240, 30 FPS и расположите его сверху. «Пример» виден только в редакторе. «Тест в OBS» показывает тестовый шар на 12 секунд, без баллов и записи в историю.
3. Войдите через Twitch как владелец канала с баллами канала. На вкладке «Награда Twitch» задайте название, описание, цену, цвет, лимиты и откат (0 отключает ограничение). Подтвердите создание. Программа управляет собственной наградой, не подключает награды других приложений. Не создавайте её вручную в Twitch.
4. Во время эфира оставьте программу запущенной. Её можно свернуть в трей или запускать с OBS через Launch Desk OBS 0.4.2 и новее. После запуска источника раньше приложения при необходимости обновите страницу в OBS.

В разделе «Оформление» нажмите «Промпт для ИИ» под веткой или бантом, чтобы прочитать и скопировать задание для генератора изображений.

После размещения программа подтверждает активацию. Снятие шара в приложении не возвращает баллы. Когда мест нет, новый шар заменяет самый старый. Если приложение закрыто, награда не отключается автоматически: при необходимости поставьте её на паузу перед выходом.

## Українська

Глядач витрачає бали каналу, а на гілці з’являється кулька з його аватаром або ініціалом. Останні 20 кульок залишаються між ефірами. Нова замінює найстарішу.

1. Встановіть застосунок або розпакуйте ZIP і відкрийте `OrnamentDesk.exe`. Налаштуйте висоту гілки (20–120 пікселів), розмір кульок і довжину підвісів. Гілку та бант можна замінити й скинути окремо (PNG, WebP або JPEG до 12 МБ). Для гілки підійде прозорий PNG 1920 × 240 або короткий фрагмент, наприклад 480 × 39. Програма ігнорує прозорі поля, зберігає пропорції та дзеркально повторює короткий фрагмент. Бант: 152 × 106.
2. Скопіюйте URL джерела в OBS, створіть джерело «Браузер» 1920 × 240, 30 FPS угорі сцени. Приклад видно лише в редакторі. Тест в OBS показує кульку на 12 секунд без списання балів.
3. Увійдіть як власник каналу з балами Twitch, налаштуйте й підтвердьте створення власної нагороди в застосунку. Нуль вимикає ліміт або час очікування. Запустіть застосунок перед ефіром. Підтримується автозапуск через Launch Desk OBS від 0.4.2.

Активації підтверджуються після розміщення. Видалення кульок не повертає бали. За потреби призупиніть нагороду перед виходом.

## English

A channel points redemption hangs a viewer's avatar or initial on a holiday branch. The last 20 ornaments persist between streams. A new ornament replaces the oldest one.

1. Install or extract the ZIP and open `OrnamentDesk.exe`. Adjust branch height (20–120 px), ornament size and hanging length. Replace or reset the branch and bow separately (PNG, WebP or JPEG up to 12 MB). Use a transparent 1920 × 240 PNG for the branch or a short tile such as 480 × 39. Transparent margins are ignored and short tiles repeat with mirrored edges, without stretching. Bow: 152 × 106.
2. Copy your source URL into an OBS Browser Source at the top of the scene, 1920 × 240, 30 FPS. Samples stay in the editor. The 12-second OBS test costs no points and does not change the saved branch.
3. Sign in as the owner of a Twitch channel with channel points. Configure and confirm creation of this app's own reward. Zero disables a limit or cooldown. Keep the app running. Launch Desk OBS 0.4.2 or later can start it with OBS, including in the tray.

The app fulfills redemptions after placement. Removing ornaments does not refund points. Pause the reward before quitting if necessary. Refresh the OBS source if it loaded before the app.

## Local data / Данные / Дані

Keep the source URL private. The source listens only on this PC. Both packages use `%APPDATA%\OrnamentDesk` for settings, the current ornaments (names, IDs and cached avatars), redemption receipts, imported images and protected Twitch credentials. Signing out removes the local credential; it does not remove the branch or the reward. The app uses Twitch Device Flow with `channel:manage:redemptions`, Helix and EventSub. Never include your profile in a bug report.

Не публикуйте URL источника и папку профиля. Выход из аккаунта не удаляет шары и награду.
Не публікуйте URL джерела й папку профілю. Вихід з облікового запису не видаляє кульки й нагороду.

## Build

Windows x64, Node.js 24.14+ (24.x), Visual Studio C++ tools and Windows SDK, Node headers with x64/node.lib (node-gyp cache or NODE_API_HEADERS), Inno Setup 6 with Russian and Ukrainian translations (ISCC_EXE). For an independent fork register a public Twitch client and replace the public ID in twitch-client.json. No client secret is needed.

```powershell
npm ci
npm test
npm run test:render
npm run build
npm run test:ui
npm run installer
npm run portable
```

Browser checks use Playwright Chromium, Edge or Chrome. To check a packaged build, set ORNAMENT_EXE to the full executable path before running the UI check. No Twitch account or OBS scene is required for tests.

GPL-2.0-or-later. See LICENSE and THIRD_PARTY_NOTICES.md.
