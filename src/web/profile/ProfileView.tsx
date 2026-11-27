// 내 경력 탭: 이력서 목록 관리, 구조 편집, 가져오기.
import { useCallback, useEffect, useRef, useState } from 'react';
import { validateResume, type Resume, type ResumeRecord } from '../../shared/resume.js';
import { api, type ResumeSummary } from '../api';
import { ImportPanel } from './ImportPanel';
import { profileApi } from './profileApi';
import { ResumeEditor } from './ResumeEditor';

interface Draft {
  title: string;
  data: Resume;
}

const UNSAVED = '저장하지 않은 변경이 있습니다. 버리고 계속할까요?';

const snapshot = (d: Draft | null) => (d ? JSON.stringify(d) : '');

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? `오늘 ${d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}`
    : d.toLocaleDateString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function ProfileView() {
  const [list, setList] = useState<ResumeSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState('');
  const [mode, setMode] = useState<'edit' | 'import'>('edit');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const dirty = !!draft && snapshot(draft) !== saved;

  const refreshList = useCallback(async () => {
    const rs = await api.resumes();
    setList(rs);
    return rs;
  }, []);

  const open = useCallback(async (id: string | null) => {
    setSelected(id);
    setError(null);
    if (!id) {
      setDraft(null);
      setSaved('');
      return;
    }
    try {
      const r = await api.resume(id);
      const d = { title: r.title, data: r.data };
      setDraft(d);
      setSaved(snapshot(d));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  /** 저장 기록이 있는 레코드를 열린 상태로 만든다 (만들기, 복제, 가져오기 직후). */
  const openRecord = (r: ResumeRecord) => {
    const d = { title: r.title, data: r.data };
    setSelected(r.id);
    setDraft(d);
    setSaved(snapshot(d));
    setMode('edit');
  };

  useEffect(() => {
    refreshList()
      .then((rs) => open(rs[0]?.id ?? null))
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoaded(true));
  }, [refreshList, open]);

  // 저장 안 된 변경이 있으면 창을 닫기 전에 묻는다.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 2500);
    return () => clearTimeout(t);
  }, [flash]);

  const guard = (): boolean => !dirty || window.confirm(UNSAVED);

  const save = useCallback(async () => {
    if (!draft || !selected || saving) return;
    const title = draft.title.trim();
    if (!title) {
      setError('이력서 이름을 입력하세요.');
      return;
    }
    const problem = validateResume(draft.data);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const r = await profileApi.save(selected, title, draft.data);
      const d = { title: r.title, data: r.data };
      setDraft(d);
      setSaved(snapshot(d));
      setFlash('저장했습니다.');
      await refreshList();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }, [draft, selected, saving, refreshList]);

  // Ctrl+S / Cmd+S
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const select = (id: string) => {
    if (id === selected && mode === 'edit') return;
    if (!guard()) return;
    setMode('edit');
    void open(id);
  };

  const createNew = () =>
    guard() &&
    run(async () => {
      const r = await profileApi.create('새 이력서');
      await refreshList();
      openRecord(r);
      setFlash('새 이력서를 만들었습니다.');
    });

  const duplicate = () =>
    selected &&
    guard() &&
    run(async () => {
      const r = await profileApi.duplicate(selected);
      await refreshList();
      openRecord(r);
      setFlash('복제했습니다.');
    });

  const remove = () => {
    if (!selected) return;
    const title = list.find((r) => r.id === selected)?.title ?? '이 이력서';
    if (!window.confirm(`"${title}"을(를) 삭제할까요?\n체크와 메모도 함께 지워지고 되돌릴 수 없습니다.`)) return;
    void run(async () => {
      await profileApi.remove(selected);
      const rs = await refreshList();
      setSaved('');
      setDraft(null);
      await open(rs[0]?.id ?? null);
      setFlash('삭제했습니다.');
    });
  };

  const exportJson = () => selected && run(() => profileApi.exportJson(selected));

  const startImport = () => {
    if (mode === 'import' || !guard()) return;
    // 편집 중이던 변경은 버린다.
    if (dirty) setDraft(saved ? (JSON.parse(saved) as Draft) : null);
    setMode('import');
  };

  const onImported = async (r: ResumeRecord) => {
    await refreshList().catch(() => undefined);
    openRecord(r);
    setFlash('가져온 이력서를 저장했습니다.');
  };

  return (
    <div className="pf-view">
      <aside className="pf-side">
        <div className="pf-side-head">
          <h2>내 이력서</h2>
          <button className="btn primary" onClick={() => void createNew()}>
            새 이력서
          </button>
        </div>
        <ul className="pf-list">
          {list.map((r) => (
            <li key={r.id}>
              <button className={`pf-item${r.id === selected && mode === 'edit' ? ' on' : ''}`} onClick={() => select(r.id)}>
                <span className="pf-item-title">{r.title}</span>
                <span className="pf-item-time">{formatTime(r.updatedAt)}</span>
              </button>
            </li>
          ))}
          {loaded && list.length === 0 && <li className="muted small pf-empty">이력서가 없습니다. 새로 만들거나 가져오세요.</li>}
        </ul>
        <div className="pf-side-actions">
          <button className="btn" onClick={() => void duplicate()} disabled={!selected || mode !== 'edit'}>
            복제
          </button>
          <button className="btn" onClick={() => void exportJson()} disabled={!selected || mode !== 'edit'}>
            JSON 내보내기
          </button>
          <button className="btn pf-danger-btn" onClick={remove} disabled={!selected || mode !== 'edit'}>
            삭제
          </button>
        </div>
        <button className={`btn pf-import-btn${mode === 'import' ? ' on' : ''}`} onClick={startImport}>
          ⤓ 가져오기 (글 붙여 넣기 · JSON)
        </button>
      </aside>

      <section className="pf-main">
        {error && (
          <div className="error" role="alert">
            {error}
            <button onClick={() => setError(null)} aria-label="닫기">
              ×
            </button>
          </div>
        )}
        {mode === 'import' ? (
          <div className="pf-scroll">
            <ImportPanel onSaved={(r) => void onImported(r)} onCancel={() => setMode('edit')} />
          </div>
        ) : draft ? (
          <>
            <div className="bar">
              <input
                className="pf-title-input"
                value={draft.title}
                aria-label="이력서 이름"
                maxLength={200}
                onChange={(e) => { const title = e.target.value; setDraft((d) => d && { ...d, title }); }}
              />
              <span className={`chip${dirty ? ' selected' : ''}`}>{dirty ? '저장 안 된 변경' : '저장됨'}</span>
              {flash && <span className="pf-flash">{flash}</span>}
              <span className="spacer" />
              <span className="muted small">Ctrl+S</span>
              <button className="btn primary" onClick={() => void save()} disabled={!dirty || saving}>
                {saving ? '저장 중…' : '저장'}
              </button>
            </div>
            <div className="pf-scroll">
              <ResumeEditor data={draft.data} onChange={(data) => setDraft((d) => d && { ...d, data })} />
            </div>
          </>
        ) : (
          <div className="placeholder">
            <h2>내 경력</h2>
            <p className="muted">{loaded ? '왼쪽에서 이력서를 고르거나 새로 만드세요.' : '불러오는 중…'}</p>
            {flash && <p className="pf-flash">{flash}</p>}
          </div>
        )}
      </section>
    </div>
  );
}
