import { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { MeasureLayout } from './MeasureLayout';
import { parseLookinBodyCSV } from '../../utils/parseLookinBodyCSV';

type ParsedRows = ReturnType<typeof parseLookinBodyCSV>;

interface Preview {
  total: number; new: number; duplicates: number;
  linked: number; unlinked: number; unlinked_ids: string[];
}
interface ImportResult { added: number; skipped: number; without_client: number }

export default function InBodyImportPage() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<ParsedRows | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [recalcResult, setRecalcResult] = useState<{ updated: number } | null>(null);
  const [backfillResult, setBackfillResult] = useState<{ scanned: number; updated: number; client_gender_filled: number; client_height_filled: number; gender_conflicts: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Safe fetch: handles non-JSON 413/500 HTML responses
  async function safePost(url: string, body: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
    const r = await fetch(url, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let data: Record<string, unknown> = {};
    try { data = await r.json(); } catch {
      const text = await r.text().catch(() => '');
      data = { error: r.status === 413 ? 'Файл слишком большой для одного запроса' : `Ошибка сервера (HTTP ${r.status})${text ? ': ' + text.slice(0, 120) : ''}` };
    }
    return { ok: r.ok, status: r.status, data };
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setLoading(true); setError(''); setPreview(null); setImportResult(null); setRows(null);
    try {
      const text = await file.text();
      const parsed = parseLookinBodyCSV(text);
      if (!parsed.length) { setError('CSV не распарсился — 0 строк. Проверьте формат файла (UTF-8, LookinBody270).'); setLoading(false); return; }
      setRows(parsed);

      // Preview: send only dedup fields (small payload)
      const previewRows = parsed.map(r => ({ inbody_id: r.inbody_id, tested_at: r.tested_at, phone: r.phone }));
      const { ok, data: json } = await safePost('/kviz/api/inbody/csv-preview', { rows: previewRows });
      if (!ok) { setError(String(json.error || 'Ошибка предпросмотра')); return; }
      setPreview(json as unknown as Preview);
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }

  async function doRecalculate() {
    setLoading(true); setError(''); setRecalcResult(null);
    try {
      const { ok, data: json } = await safePost('/kviz/api/inbody/recalculate', {});
      if (!ok) { setError(String(json.error || 'Ошибка пересчёта')); return; }
      setRecalcResult({ updated: Number(json.updated ?? 0) });
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }

  async function doBackfillQrMeta() {
    setLoading(true); setError(''); setBackfillResult(null);
    try {
      const { ok, data: json } = await safePost('/kviz/api/inbody/backfill-qr-meta', {});
      if (!ok) { setError(String(json.error || 'Ошибка заполнения')); return; }
      setBackfillResult({
        scanned: Number(json.scanned ?? 0),
        updated: Number(json.updated ?? 0),
        client_gender_filled: Number(json.client_gender_filled ?? 0),
        client_height_filled: Number(json.client_height_filled ?? 0),
        gender_conflicts: Number(json.gender_conflicts ?? 0),
      });
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }

  async function doImport() {
    if (!rows) return;
    setLoading(true); setError('');
    try {
      const CHUNK = 50;
      let added = 0, skipped = 0, without_client = 0;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK);
        const { ok, data: json } = await safePost('/kviz/api/inbody/csv-import', { rows: chunk });
        if (!ok) { setError(String(json.error || 'Ошибка импорта')); return; }
        added         += Number(json.added ?? 0);
        skipped       += Number(json.skipped ?? 0);
        without_client += Number(json.without_client ?? 0);
      }
      setImportResult({ added, skipped, without_client });
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }

  return (
    <MeasureLayout active="reports">
      <div style={{ padding: '24px 16px', maxWidth: 560, margin: '0 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 24 }}>
          <button onClick={() => navigate('/measure/reports')}
            style={{ fontSize: 13, padding: '6px 12px', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--text)' }}>
            ← Отчёты
          </button>
          <span style={{ fontWeight: 700, fontSize: 18, color: '#1a1a2e' }}>Импорт InBody CSV</span>
        </div>

        <div style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px', marginBottom: 20, fontSize: 13, color: 'var(--text-2)' }}>
          Загрузите файл <b>inbody270_data.csv</b> из LookinBody Web. Файл не сохраняется — только читается в браузере.
        </div>

        <button
          style={{ padding: '12px 24px', background: 'var(--primary)', color: 'var(--surface)', border: 'none', borderRadius: 8,
            fontWeight: 600, fontSize: 15, cursor: loading ? 'wait' : 'pointer', fontFamily: 'inherit',
            width: '100%', marginBottom: 10, opacity: loading ? 0.7 : 1 }}
          onClick={() => fileRef.current?.click()}
          disabled={loading}
        >
          {loading ? 'Обработка…' : 'Выбрать файл CSV…'}
        </button>
        <button
          style={{ padding: '10px 24px', background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8,
            fontWeight: 600, fontSize: 14, cursor: loading ? 'wait' : 'pointer', fontFamily: 'inherit',
            width: '100%', marginBottom: 16, opacity: loading ? 0.7 : 1 }}
          onClick={doRecalculate}
          disabled={loading}
          title="Пересчитать data и числовые поля для всех CSV-тестов из сохранённого raw"
        >
          Пересчитать InBody (исправить CSV)
        </button>
        {recalcResult && (
          <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 10, padding: '10px 16px', marginBottom: 16, fontSize: 14, color: 'var(--success)' }}>
            ✓ Пересчитано тестов: <b>{recalcResult.updated}</b>
          </div>
        )}
        <button
          style={{ padding: '10px 24px', background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8,
            fontWeight: 600, fontSize: 14, cursor: loading ? 'wait' : 'pointer', fontFamily: 'inherit',
            width: '100%', marginBottom: backfillResult ? 8 : 16, opacity: loading ? 0.7 : 1 }}
          onClick={doBackfillQrMeta}
          disabled={loading}
          title="Дозаполнить пол/возраст/рост из raw_qr для старых QR-тестов без этих полей"
        >
          Дозаполнить пол/возраст/рост из QR
        </button>
        {backfillResult && (
          <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 10, padding: '10px 16px', marginBottom: 16, fontSize: 13, color: 'var(--success)' }}>
            ✓ Просмотрено: <b>{backfillResult.scanned}</b>, обновлено тестов: <b>{backfillResult.updated}</b>
            {backfillResult.client_gender_filled > 0 && `, пол в карточках: ${backfillResult.client_gender_filled}`}
            {backfillResult.client_height_filled > 0 && `, рост в карточках: ${backfillResult.client_height_filled}`}
            {backfillResult.gender_conflicts > 0 && <span style={{ color: 'var(--warning)' }}>, конфликтов пола: {backfillResult.gender_conflicts}</span>}
          </div>
        )}
        <input ref={fileRef} type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={handleFile} />

        {error && (
          <div style={{ color: 'var(--danger)', marginBottom: 16, fontSize: 14, padding: '10px 14px',
            background: 'var(--danger-soft)', border: '1px solid var(--danger)', borderRadius: 8 }}>
            {error}
          </div>
        )}

        {preview && !importResult && (
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '20px', marginBottom: 20 }}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 14 }}>Предпросмотр</div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
              <tbody>
                {[
                  ['Всего строк', preview.total, 'var(--text)'],
                  ['Новых', preview.new, 'var(--success)'],
                  ['Дублей (уже в базе)', preview.duplicates, 'var(--text-3)'],
                  ['С привязкой к клиенту', preview.linked, 'var(--info)'],
                  ['Без клиента', preview.unlinked, preview.unlinked > 0 ? 'var(--warning)' : 'var(--text-3)'],
                ].map(([label, val, color]) => (
                  <tr key={String(label)}>
                    <td style={{ padding: '5px 0', color: 'var(--text-2)' }}>{label}</td>
                    <td style={{ padding: '5px 0', fontWeight: 700, color: String(color) }}>{val}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.unlinked_ids.length > 0 && (
              <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text-3)', lineHeight: 1.5 }}>
                Без клиента (ID): {preview.unlinked_ids.join(', ')}{preview.unlinked_ids.length === 20 ? ' …' : ''}
              </div>
            )}
            {preview.new > 0 ? (
              <button
                onClick={doImport} disabled={loading}
                style={{ marginTop: 18, padding: '12px 24px', background: 'var(--accent)', color: 'var(--surface)',
                  border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 15, cursor: loading ? 'wait' : 'pointer',
                  fontFamily: 'inherit', width: '100%', opacity: loading ? 0.7 : 1 }}
              >
                {loading ? 'Импорт…' : `Импортировать ${preview.new} новых`}
              </button>
            ) : (
              <div style={{ marginTop: 16, padding: '10px', background: 'var(--success-soft)', border: '1px solid var(--success)',
                borderRadius: 8, fontSize: 14, color: 'var(--success)', textAlign: 'center' }}>
                Все строки уже в базе — нечего импортировать
              </div>
            )}
          </div>
        )}

        {importResult && (
          <div style={{ background: 'var(--success-soft)', border: '1px solid var(--success)', borderRadius: 12, padding: '20px' }}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 10, color: 'var(--success)' }}>✓ Импорт завершён</div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
              <tbody>
                {[
                  ['Добавлено', importResult.added, 'var(--success)'],
                  ['Пропущено дублей', importResult.skipped, 'var(--text-3)'],
                  ['Без клиента', importResult.without_client, importResult.without_client > 0 ? 'var(--warning)' : 'var(--text-3)'],
                ].map(([label, val, color]) => (
                  <tr key={String(label)}>
                    <td style={{ padding: '4px 0', color: 'var(--text-2)' }}>{label}</td>
                    <td style={{ padding: '4px 0', fontWeight: 700, color: String(color) }}>{val}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(importResult.without_client > 0) && (
              <div style={{ marginTop: 12, fontSize: 13, color: 'var(--text-2)' }}>
                Непривязанные тесты можно привязать вручную через экран «InBody без клиента».
              </div>
            )}
            <button onClick={() => { setRows(null); setPreview(null); setImportResult(null); }}
              style={{ marginTop: 16, padding: '9px 20px', background: 'var(--surface-2)', color: 'var(--text)',
                border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit', fontSize: 14 }}>
              Загрузить ещё
            </button>
          </div>
        )}
      </div>
    </MeasureLayout>
  );
}
