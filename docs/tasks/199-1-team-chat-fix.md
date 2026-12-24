Модуль: team-chat

ТЗ 199.1. Чат сотрудников: имена в списке чатов. SQL-199-1 Сергей выполняет сам, SQL в репо не создавать.

═══════════════════════════════════════
ЧАСТЬ 1 — Имена
═══════════════════════════════════════
- src/http/teamChat.ts, список чатов: выборка сотрудников фильтрует по колонке is_fired, которой в app_users нет. Из-за этого имена пустые или «Неизвестно». Заменить: брать всех сотрудников без фильтра (у уволенных имя тоже нужно в старой переписке).
- Во всех запросах этого файла проверять error и отдавать понятный текст по-русски, а не текст базы. Сейчас ошибки добавления участников при создании чата не читаются: чат без участников не должен оставаться.

═══════════════════════════════════════
ЧАСТЬ 2 — Колонки базы (для сведения)
═══════════════════════════════════════
- team_chats: id, kind, name, created_by, updated_at, is_archived.
- team_chat_members: chat_id, user_id, role, joined_at, is_pinned, last_read_at.
- team_messages: id, chat_id, sender_id, kind, body, reply_to, forwarded_from, file_path, file_name, file_size, file_mime, is_edited, is_deleted, is_pinned, created_at, edited_at.
- Значения: team_chats.kind: dm, group, channel, notes; role: owner, admin, member; team_messages.kind: text, image, file, voice, system.

═══════════════════════════════════════
ЧАСТЬ 3 — Сборка, коммит, документация
═══════════════════════════════════════
Обнови docs/modules/team-chat.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md.

```
npm run build
git add <только файлы этой задачи>
git commit -m "task 199.1: чат — имена в списке, проверка ошибок"
git push origin main
```
