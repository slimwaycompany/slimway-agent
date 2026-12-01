Модуль: crm-leads

ТЗ 117.1 — СРОЧНО: белый экран во вкладке «Настройки» после ТЗ 117 (React error #130)

═══════════════════════════════════════════

ЧАСТЬ 0 — Причина (найдена, делать только это)

- `git pull --rebase origin main`, `git status`. Прочитать `CLAUDE.md`, `docs/modules/crm-leads.md`.
- После коммита 8beb9d4 (ТЗ 117) Настройки открываются белым экраном, в консоли «Minified React error #130, args[]=undefined» — рендерится компонент, равный undefined.
- Причина: общий компонент `kviz/client/src/components/ui/Icon.tsx` принимает проп `icon` (компонент Lucide) и размеры только 16 | 20 | 24: `Icon({ icon: Ic, size })`. В ТЗ 117 его вызывают с пропом `name="..."` (строкой) — `Ic` = undefined → React #130:
  - `kviz/client/src/pages/crm/FunnelsSettings.tsx:249` — `<Icon name="SlidersHorizontal" size={14} />`;
  - `kviz/client/src/pages/crm/StageWindowEditor.tsx:131` — `<Icon name={typeIcon(item.type)} size={14} style=… />`;
  - `kviz/client/src/pages/crm/StageWindowEditor.tsx:602` — `<Icon name={tm.icon} size={13} style=… />`;
  - `TYPE_META` (StageWindowEditor.tsx:38–50) хранит иконки строками, `typeIcon()` возвращает строку.
- `vite build` типы не проверяет, поэтому сборка прошла. `npx tsc --noEmit` эти строки показывает (TS2322 по size и name).

═══════════════════════════════════════════

ЧАСТЬ 1 — Исправление

- `Icon.tsx` НЕ менять (общий компонент дизайн-системы).
- `FunnelsSettings.tsx`: `import { SlidersHorizontal } from 'lucide-react';` и `<Icon icon={SlidersHorizontal} size={16} />`.
- `StageWindowEditor.tsx`:
  - `import type { LucideIcon } from 'lucide-react';` и импорт компонентов `SquareCheck, CircleDot, List, ChevronsDown, ToggleLeft, Star, AlignLeft, MessageSquare, Hash, Calendar, Heading1, Info, Square` из `lucide-react` (все есть в установленной версии 1.75.0);
  - в `TYPE_META` поле `icon: LucideIcon` и компоненты вместо строк;
  - `typeIcon(type): LucideIcon` — по умолчанию `Square`;
  - строки 131 и 602: цвет и `flexShrink` — на обёртку: `<span style={{ display: 'inline-flex', color: 'var(--primary)', flexShrink: 0 }}><Icon icon={…} size={16} /></span>`.
- Поиском по всему `kviz/client/src` убедиться, что больше нигде нет `<Icon name=` и `<Icon … style=`:

```bash
grep -rn "<Icon name=\|<Icon [^>]*style=" kviz/client/src
```

═══════════════════════════════════════════

ЧАСТЬ 2 — Проверка, сборка, документация, коммит

```bash
cd kviz/client && npx tsc --noEmit -p . 2>&1 | grep -E "StageWindowEditor|FunnelsSettings" ; cd ../..
npm run build
```

- В выводе tsc не должно остаться ошибок TS2322 по `Icon` в этих двух файлах (старые TS2352 про `Record<string, unknown>` не трогать).
- Обнови docs/modules/crm-leads.md, docs/STATE.md и docs/QUEUE.md по разделу 8 CLAUDE.md. В «Ключевые решения» crm-leads.md (или ui.md): «`Icon` принимает только `icon={КомпонентLucide}` и size 16/20/24; строковых имён нет».
- Что проверить Сергею: Настройки открываются; Настройки → Воронки CRM → у этапа значок «Окно этапа» → открывается редактор, иконки типов пунктов видны.

```bash
git add -A
git commit -m "task 117.1: fix Settings white screen — Icon used with name prop (React #130)"
git push origin main
```
