// 이력서 목록, 편집, 가져오기.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { RESUME_TYPE, validateResume, type Resume, type ResumeRecord } from '../../shared/resume.js';
import { api, type ResumeSummary } from '../api';
import { useDialogs } from '../ui/dialogs';
import { Icon } from '../ui/Icon';
import { toast, withHk } from '../ui/hk';
import { FormDialog } from '../ui/FormDialog';
import { ErrorBanner } from '../ui/parts';
import { go, href } from '../ui/route';
import { ImportPanel } from './ImportPanel';
import { profileApi } from './profileApi';
import { ResumeEditor } from './ResumeEditor';

interface Draft {
  title: string;
  documentType: string;
  data: Resume;
}

const snapshot = (d: Draft | null) => (d ? JSON.stringify(d) : '');

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface Props {
  /** undefined: 다른 화면이 보이는 중 (상태만 유지), null: 목록, 'import': 가져오기, 그 밖: 편집할 이력서 id */
  sub: string | null | undefined;
  jobId?: string;
  applicationId?: string;
  /** 머리글 경로에 보일 이름 */
  onTitle: (title: string | null) => void;
}

export function ProfileView({ sub, jobId, applicationId, onTitle }: Props) {
  const dialogs = useDialogs();
  const [list, setList] = useState<ResumeSummary[]>([]);
  const [types, setTypes] = useState<string[]>([RESUME_TYPE]);
  const [activeType, setActiveType] = useState<string>(RESUME_TYPE);
  const [renamingType, setRenamingType] = useState<string | null>(null);
  const [newType, setNewType] = useState<string | null>(null);
  const [typeError, setTypeError] = useState<string | null>(null);
  const [creatingType, setCreatingType] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);

  const view: 'list' | 'import' | 'edit' | 'hidden' = sub === undefined ? 'hidden' : sub === null ? 'list' : sub === 'import' ? 'import' : 'edit';
  const visibleDocs = list.filter((record) => record.documentType === activeType);
  const dirty = !!draft && snapshot(draft) !== saved;

  const refreshList = useCallback(async () => {
    const [rs, documentTypes] = await Promise.all([api.resumes(), profileApi.documentTypes()]);
    setTypes(documentTypes);
    setActiveType((current) => (documentTypes.includes(current) ? current : (documentTypes[0] ?? RESUME_TYPE)));
    setList(rs);
    return rs;
  }, []);

  const open = useCallback(async (id: string) => {
    setSelected(id);
    setError(null);
    try {
      const r = await api.resume(id);
      const d = { title: r.title, data: r.data, documentType: r.documentType };
      setDraft(d);
      setSaved(snapshot(d));
    } catch (e) {
      setError((e as Error).message);
      setDraft(null);
    }
  }, []);

  /** 저장된 레코드를 바로 편집 화면으로 연다 (만들기, 복제, 가져오기 직후). */
  const openRecord = (r: ResumeRecord) => {
    const d = { title: r.title, data: r.data, documentType: r.documentType };
    setSelected(r.id);
    setDraft(d);
    setSaved(snapshot(d));
    setActiveType(r.documentType);
    go('resume', `edit/${r.id}`);
  };

  useEffect(() => {
    refreshList()
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoaded(true));
  }, [refreshList]);

  const confirmDiscard = () =>
    dialogs.confirm({
      title: '저장하지 않은 변경을 버릴까요?',
      body: `「${draft?.title || '이 이력서'}」에 저장하지 않은 변경이 있습니다. 버리면 되돌릴 수 없습니다.`,
      action: '변경 버리기',
      danger: true,
    });

  // 다른 화면(처음 설정, 이력서 화면)에서 이력서가 생겼을 수 있으니 보일 때마다 목록을 다시 읽는다.
  useEffect(() => {
    if (view === 'list' || view === 'edit') void refreshList().catch(() => undefined);
  }, [view, refreshList]);

  // 편집 화면으로 돌아왔는데 고친 것이 없으면 최신 내용을 다시 읽는다 (이력서 화면에서 레이아웃을 바꿨을 수 있다).
  // biome-ignore lint/correctness/useExhaustiveDependencies: 화면이 바뀔 때만 본다
  useEffect(() => {
    if (view === 'edit' && sub && sub === selected && !dirty) void open(sub);
  }, [view]);

  // 주소로 다른 이력서를 열 때 (목록 클릭, 뒤로 가기)
  const pendingNav = useRef(false);
  useEffect(() => {
    if (view !== 'edit' || !sub || sub === selected || pendingNav.current) return;
    if (!dirty) {
      void open(sub);
      return;
    }
    pendingNav.current = true;
    void confirmDiscard().then((ok) => {
      pendingNav.current = false;
      if (ok) void open(sub);
      else if (selected) go('resume', `edit/${selected}`, { replace: true });
    });
  }, [sub]);

  useEffect(() => {
    if (view === 'hidden') return;
    onTitle(view === 'edit' && draft ? draft.title.trim() || '이름 없는 이력서' : view === 'import' ? '가져오기' : null);
  }, [view, draft?.title, onTitle]);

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

  // 행마다 있는 「더 보기」 메뉴를 hk.js에 알린다.
  useEffect(() => {
    if (view === 'hidden' || !root.current) return;
    const el = root.current;
    withHk((hk) => hk.initMenus(el));
  }, [view, list, selected, activeType]);

  const save = useCallback(async () => {
    if (!draft || !selected || saving) return;
    const title = draft.title.trim();
    if (!title) {
      setError('이력서 이름을 입력해 주세요.');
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
      const r = await profileApi.save(selected, title, draft.data, draft.documentType);
      const d = { title: r.title, data: r.data, documentType: r.documentType };
      setDraft(d);
      setSaved(snapshot(d));
      setActiveType(r.documentType);
      toast('변경 사항을 저장했습니다.');
      await refreshList();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }, [draft, selected, saving, refreshList]);

  // Ctrl+S / Cmd+S (편집 화면에서만)
  const saveRef = useRef(save);
  saveRef.current = save;
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (viewRef.current !== 'edit') return;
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

  /** 편집 중인 변경을 버려도 되는지 묻고 진행한다. */
  const guarded = async (fn: () => Promise<void> | void) => {
    if (dirty && !(await confirmDiscard())) return;
    if (dirty) setSaved(snapshot(draft)); // 버리기로 했으니 다음 화면에서 다시 묻지 않는다.
    await fn();
  };

  const createNew = () =>
    guarded(() =>
      run(async () => {
        const r = await profileApi.create(`새 ${activeType}`, undefined, activeType);
        await refreshList();
        openRecord(r);
        toast(activeType === RESUME_TYPE ? '새 이력서를 만들었습니다.' : '새 문서를 만들었습니다.');
      }),
    );

  const duplicate = (id: string) =>
    guarded(() =>
      run(async () => {
        const r = await profileApi.duplicate(id);
        await refreshList();
        openRecord(r);
        toast('복제했습니다.');
      }),
    );

  const remove = async (id: string) => {
    const title = list.find((r) => r.id === id)?.title ?? '이 이력서';
    const ok = await dialogs.confirm({
      title: '이력서를 삭제할까요?',
      body: `「${title}」과 체크, 메모, AI 대화가 함께 삭제됩니다. 삭제한 뒤에는 되돌릴 수 없습니다.`,
      action: '삭제',
      danger: true,
    });
    if (!ok) return;
    void run(async () => {
      await profileApi.remove(id);
      await refreshList();
      if (selected === id) {
        setSelected(null);
        setDraft(null);
        setSaved('');
      }
      go('resume', 'list', { replace: view === 'edit' });
      toast('삭제했습니다.');
    });
  };

  const exportJson = (id: string) => run(() => profileApi.exportJson(id));

  const onRowClick = (e: MouseEvent, id: string) => {
    if (id === selected || !dirty) return; // 주소가 바뀌면 effect가 연다
    e.preventDefault();
    void guarded(() => {
      void open(id);
      go('resume', `edit/${id}`);
    });
  };

  const onImported = async (r: ResumeRecord) => {
    await refreshList().catch(() => undefined);
    if (dirty && !(await confirmDiscard())) {
      go('resume', 'list');
      toast('가져온 이력서를 저장했습니다.');
      return;
    }
    openRecord(r);
    toast('가져온 이력서를 저장했습니다.');
  };

  const rowMenu = (r: ResumeSummary, prefix: string) => (
    <>
      <button
        className="hk-btn hk-btn--icon"
        type="button"
        popoverTarget={`${prefix}-${r.id}`}
        aria-haspopup="menu"
        aria-expanded="false"
        aria-label={`${r.title} 더 보기`}
      >
        <Icon name="more" />
      </button>
      <div className="hk-menu" id={`${prefix}-${r.id}`} popover="auto" role="menu" aria-label={`${r.title} 작업`}>
        <button className="hk-menu__item" type="button" role="menuitem" onClick={() => void duplicate(r.id)}>
          <Icon name="copy" small />
          복제
        </button>
        <button className="hk-menu__item" type="button" role="menuitem" onClick={() => void exportJson(r.id)}>
          <Icon name="download" small />
          JSON 내보내기
        </button>
        <button className="hk-menu__item hk-menu__item--danger" type="button" role="menuitem" onClick={() => void remove(r.id)}>
          <Icon name="trash" small />
          삭제
        </button>
      </div>
    </>
  );

  if (view === 'hidden') return null;

  return (
    <main id="main" className="dym-page dym-page--narrow" ref={root}>
      {view === 'import' && <ImportPanel documentType={activeType} error={error} onError={setError} onSaved={(r) => void onImported(r)} />}

      {view === 'list' && (
        <>
          <div className="hk-page-header">
            <div className="hk-page-header__text">
              <h1>이력서 목록</h1>
            </div>
            <div className="hk-page-header__actions">
              <a className="hk-btn" href={href('resume', 'import')}>
                <Icon name="upload" small />
                가져오기
              </a>
              <button className="hk-btn hk-btn--primary" type="button" onClick={() => void createNew()}>
                <Icon name="plus" small />새 {activeType}
              </button>
            </div>
          </div>
          <div className="hk-cluster" role="group" aria-label="문서 유형">
            {types.map((type) => (
              <button
                key={type}
                type="button"
                className={`hk-btn hk-btn--sm ${activeType === type ? 'hk-btn--primary' : 'hk-btn--ghost'}`}
                aria-pressed={activeType === type}
                onClick={() => setActiveType(type)}
              >
                {type}
              </button>
            ))}
            <button
              className="hk-btn hk-btn--sm"
              type="button"
              onClick={() => {
                setTypeError(null);
                setRenamingType(null);
                setNewType('');
              }}
            >
              <Icon name="plus" small />
              문서 탭 추가
            </button>
            <button
              className="hk-btn hk-btn--sm hk-btn--ghost"
              type="button"
              onClick={() => {
                setTypeError(null);
                setRenamingType(activeType);
                setNewType(activeType);
              }}
            >
              탭 이름 변경
            </button>
          </div>
          <FormDialog
            open={newType !== null}
            title={renamingType ? '탭 이름 변경' : '문서 탭 추가'}
            submitLabel={renamingType ? '저장' : '추가'}
            busy={creatingType}
            error={typeError}
            onClose={() => setNewType(null)}
            onSubmit={async (event) => {
              event.preventDefault();
              const name = newType?.trim();
              if (creatingType) return;
              if (!name) {
                setTypeError('탭 이름을 입력해 주세요.');
                return;
              }
              setCreatingType(true);
              setTypeError(null);
              try {
                if (renamingType) {
                  setTypes(await profileApi.renameDocumentType(renamingType, name));
                  setList((records) => records.map((record) => (record.documentType === renamingType ? { ...record, documentType: name } : record)));
                  setDraft((current) => (current?.documentType === renamingType ? { ...current, documentType: name } : current));
                  setSaved((previous) => {
                    if (!previous) return previous;
                    const stored = JSON.parse(previous) as Draft;
                    return stored.documentType === renamingType ? snapshot({ ...stored, documentType: name }) : previous;
                  });
                } else {
                  setTypes(await profileApi.addDocumentType(name));
                }
                setActiveType(name);
                setNewType(null);
              } catch (err) {
                setTypeError((err as Error).message);
              } finally {
                setCreatingType(false);
              }
            }}
          >
            <div className="hk-field">
              <label className="hk-label" htmlFor="pf-new-type">
                탭 이름
              </label>
              <input id="pf-new-type" className="hk-input" required maxLength={20} value={newType ?? ''} onChange={(event) => setNewType(event.target.value)} />
            </div>
          </FormDialog>
          {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
          {dirty && draft && selected && (
            <div className="hk-banner hk-banner--warning">
              <Icon name="alert" />
              <div className="hk-banner__body">
                <p className="hk-banner__title">「{draft.title || '이름 없는 이력서'}」에 저장하지 않은 변경이 있습니다</p>
                <p>
                  <a href={href('resume', `edit/${selected}`)}>편집 화면으로 돌아가서</a> 저장해 주세요.
                </p>
              </div>
            </div>
          )}
          {loaded && visibleDocs.length === 0 ? (
            <div className="hk-empty hk-panel">
              <Icon name="file" />
              <h2 className="hk-empty__title">{activeType === RESUME_TYPE ? '아직 이력서가 없습니다' : `아직 저장된 ${activeType} 문서가 없습니다`}</h2>
              <p className="hk-empty__desc">새로 만들거나 가져오세요.</p>
              <div className="hk-empty__actions">
                <a className="hk-btn" href={href('resume', 'import')}>
                  {activeType} 가져오기
                </a>
              </div>
            </div>
          ) : (
            <section className="hk-panel" aria-labelledby="pf-list-title">
              <div className="hk-panel__header">
                <h2 className="hk-panel__title" id="pf-list-title">
                  {activeType === RESUME_TYPE ? '내 이력서' : activeType}
                </h2>
                {loaded && <span className="hk-text-ui hk-text-muted">{visibleDocs.length}개</span>}
              </div>
              {!loaded ? (
                <div className="hk-stack hk-gap-2" aria-hidden="true">
                  <span className="hk-skeleton dym-w-70" />
                  <span className="hk-skeleton dym-w-40" />
                </div>
              ) : (
                <ul className="hk-list">
                  {visibleDocs.map((r) => (
                    <li key={r.id} className="hk-list__item">
                      <span className="hk-list__icon">
                        <Icon name="file" />
                      </span>
                      <a className="hk-list__main dym-row-link" href={href('resume', `edit/${r.id}`)} onClick={(e) => onRowClick(e, r.id)}>
                        <span className="hk-list__title">{r.title}</span>
                        <span className="hk-list__meta">고친 시각 {formatTime(r.updatedAt)}</span>
                      </a>
                      {r.id === selected && dirty && <span className="hk-badge hk-badge--warning">저장 안 됨</span>}
                      <a className="hk-btn hk-btn--sm" href={href('resume', r.id)} aria-label={`${r.title} 다듬기`}>
                        다듬기
                      </a>
                      {rowMenu(r, 'pf-menu')}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}

      {view === 'edit' && (
        <>
          <div className="hk-page-header">
            <div className="hk-page-header__text">
              <h1>{draft?.title.trim() || '이름 없는 이력서'}</h1>
              <p className="hk-page-header__desc">
                {dirty ? (
                  <span className="hk-badge hk-badge--warning">저장하지 않은 변경 있음</span>
                ) : (
                  <span className="hk-badge hk-badge--success">저장됨</span>
                )}{' '}
                <span className="hk-text-ui">
                  <kbd className="hk-kbd">Ctrl</kbd> + <kbd className="hk-kbd">S</kbd>로 저장합니다.
                </span>
              </p>
            </div>
            <div className="hk-page-header__actions">
              {applicationId ? (
                <button type="button" className="hk-btn" onClick={() => void guarded(() => go('tracker', applicationId))}>
                  <Icon name="chevron-left" small /> 지원 공고로 돌아가기
                </button>
              ) : (
                <a className="hk-btn" href={href('resume', 'list')}>
                  이력서 목록
                </a>
              )}
              {selected && draft && (
                <a className="hk-btn" href={href('resume', selected, jobId)}>
                  다듬기
                </a>
              )}
              {selected && list.find((r) => r.id === selected) && rowMenu(list.find((r) => r.id === selected)!, 'pf-edit-menu')}
              <button className="hk-btn hk-btn--primary" type="button" onClick={() => void save()} disabled={!dirty} aria-busy={saving || undefined}>
                변경 사항 저장
              </button>
            </div>
          </div>
          {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
          {!draft || selected !== sub ? (
            <section className="hk-panel" aria-label="이력서 불러오는 중">
              <p className="hk-msg__status">
                <span className="hk-spinner" aria-hidden="true" />
                이력서를 불러오고 있습니다
              </p>
            </section>
          ) : (
            <ResumeEditor
              data={draft.data}
              onChange={(data) => setDraft((d) => d && { ...d, data })}
              head={
                <div className="hk-stack">
                  <div className="hk-field">
                    <label className="hk-label" htmlFor="pf-document-type">
                      문서 유형
                    </label>
                    <select
                      id="pf-document-type"
                      className="hk-select"
                      value={draft.documentType}
                      onChange={(event) => {
                        const documentType = event.target.value;
                        setDraft((d) => d && { ...d, documentType });
                      }}
                    >
                      {types.map((type) => (
                        <option key={type}>{type}</option>
                      ))}
                    </select>
                  </div>
                  <div className="hk-field">
                    <label className="hk-label" htmlFor="pf-title">
                      {draft.documentType === RESUME_TYPE ? '이력서 이름' : '문서 이름'}
                    </label>
                    <input
                      className="hk-input"
                      id="pf-title"
                      value={draft.title}
                      maxLength={200}
                      aria-describedby="pf-title-help"
                      onChange={(e) => {
                        const title = e.target.value;
                        setDraft((d) => d && { ...d, title });
                      }}
                    />
                    <p className="hk-help" id="pf-title-help">
                      목록에서 문서를 구분하는 이름입니다.
                    </p>
                  </div>
                </div>
              }
            />
          )}
        </>
      )}
    </main>
  );
}
