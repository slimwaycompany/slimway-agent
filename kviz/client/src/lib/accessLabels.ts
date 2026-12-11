export const ACTION_COLUMNS = [
  { key: 'view',   label: 'Видеть' },
  { key: 'create', label: 'Создать / выполнить' },
  { key: 'edit',   label: 'Изменить' },
  { key: 'post',   label: 'Провести' },
  { key: 'unpost', label: 'Отменить проведение' },
  { key: 'delete', label: 'Удалить' },
  { key: 'status', label: 'Статус' },
  { key: 'print',  label: 'Печать' },
  { key: 'export', label: 'Экспорт' },
] as const;

export type AccessActionKey = typeof ACTION_COLUMNS[number]['key'];
