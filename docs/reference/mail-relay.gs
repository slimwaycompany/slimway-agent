/**
 * SlimWay mail relay — Google Apps Script
 *
 * Настройка (один раз):
 * 1. В Apps Script: Файл → Настройки проекта → Script Properties
 *    Добавить ключ: RELAY_SECRET  Значение: <ваш секрет из env MAIL_RELAY_SECRET>
 * 2. Развернуть: Развернуть → Новое развёртывание → Тип: Веб-приложение
 *    Выполнять от имени: Меня (учётная запись Gmail)
 *    Доступ: Любой
 * 3. Скопировать URL и добавить в Render env:
 *    MAIL_RELAY_URL=<скопированный URL>
 *    MAIL_RELAY_SECRET=<тот же секрет>
 *
 * Формат запроса (POST, Content-Type: application/json):
 *   { secret, to, subject, html, text }
 * Ответ при успехе: { ok: true }
 * Ответ при ошибке: { ok: false, error: "..." } с HTTP 403 или 500
 */

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    var props = PropertiesService.getScriptProperties();
    var secret = props.getProperty('RELAY_SECRET');
    if (!secret || data.secret !== secret) {
      return ContentService
        .createTextOutput(JSON.stringify({ ok: false, error: 'forbidden' }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    var to      = String(data.to      || '');
    var subject = String(data.subject || '');
    var html    = String(data.html    || '');
    var text    = String(data.text    || '');
    if (!to || !subject) {
      return ContentService
        .createTextOutput(JSON.stringify({ ok: false, error: 'missing fields' }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    GmailApp.sendEmail(to, subject, text, { htmlBody: html });
    return ContentService
      .createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
