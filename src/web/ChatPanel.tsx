// 이력서 작업 화면 오른쪽의 AI 패널. 좁은 화면에서는 아래에 붙고, 누르면 펼쳐진다.
import { type FormEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { Message } from './aiApi';
import { useDialogs } from './ui/dialogs';
import { announce, withHk } from './ui/hk';
import { Icon } from './ui/Icon';
import { href } from './ui/route';
import type { Workspace } from './workspace';

const STATUS_LABEL = { edited: '수정안 있음', cited: '근거 있음', partial: '일부 근거', missing: '확인 필요' } as const;
const STATUS_BADGE = { edited: 'hk-badge--success', cited: '', partial: 'hk-badge--warning', missing: 'hk-badge--warning' } as const;

const short = (text: string, n: number) => (text.length > n ? `${text.slice(0, n)}…` : text);

function Coverage({ m }: { m: Message }) {
  if (!m.coverage.length) return null;
  const coverage = m.coverage.map((item) => ({ ...item, status: item.evidence?.length ? item.status : ('missing' as const) }));
  const missing = coverage.filter((c) => c.status === 'missing' || c.status === 'partial').length;
  return (
    <details className="hk-tool" data-status={missing ? 'pending' : 'success'}>
      <summary>
        <Icon name={missing ? 'alert' : 'check'} className="hk-tool__icon" />
        <span className="hk-tool__name">공고 요구사항 {m.coverage.length}개</span>
        <span className="hk-tool__detail">확인 필요 {missing}개</span>
      </summary>
      <div className="hk-tool__body">
        <ul className="dym-coverage">
          {coverage.map((c) => (
            <li key={`${c.status}-${c.requirement}`}>
              <span className={`hk-badge ${STATUS_BADGE[c.status]}`}>{STATUS_LABEL[c.status]}</span>
              <div className="hk-stack hk-gap-2">
                <span>{c.requirement}</span>
                {c.evidence?.map(({ itemId, text }) => (
                  <p className="hk-text-ui hk-text-muted" key={itemId}>
                    이력서 원문 · {text}
                  </p>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

export function ChatPanel({ ws }: { ws: Workspace }) {
  const dialogs = useDialogs();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const enabled = useMemo(() => ws.providers.filter((p) => p.enabled), [ws.providers]);
  const defaultId = ws.providers.find((p) => p.isDefault && p.enabled)?.id ?? enabled[0]?.id ?? '';
  const [providerId, setProviderId] = useState('');
  const chosen = enabled.some((p) => p.id === providerId) ? providerId : defaultId;
  const chosenLabel = enabled.find((p) => p.id === chosen)?.label ?? '없음';
  const root = useRef<HTMLElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (enabled.length > 1 && root.current) {
      const el = root.current;
      withHk((hk) => hk.initMenus(el));
    }
  }, [enabled.length]);

  // 새 메시지가 오면 맨 아래로 (읽던 위치가 바닥 근처일 때만).
  useEffect(() => {
    const el = log.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }, [ws.messages.length, ws.running]);

  const wasRunning = useRef(ws.running);
  useEffect(() => {
    if (ws.running === wasRunning.current) return;
    wasRunning.current = ws.running;
    announce(ws.running ? '답변을 작성하고 있습니다' : '답변을 완료했습니다');
  }, [ws.running]);

  const canSend = enabled.length > 0 && !ws.running && !!ws.record;

  const submit = (message: string) => {
    if (!message.trim() || !canSend) return;
    ws.send(message.trim(), chosen || undefined);
    setText('');
    setOpen(true);
    requestAnimationFrame(() => {
      if (log.current) log.current.scrollTop = log.current.scrollHeight;
    });
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit(text);
  };

  // Enter 보내기, Shift+Enter 줄바꿈. 한글 입력 중의 Enter는 글자 확정이라 보내지 않는다.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    submit(text);
  };

  const newThread = async () => {
    const ok = await dialogs.confirm({
      title: '새 대화를 시작할까요?',
      body: '지금까지의 대화와 아직 처리하지 않은 제안이 지워집니다.',
      action: '대화 지우기',
      danger: true,
    });
    if (ok) await ws.clearThread();
  };

  const answer = (question: string, choice: string) => submit(`질문: ${question}\n답: ${choice}`);
  const quick = ws.checked.length
    ? ['체크한 곳을 공고에 맞게 다듬어줘', '체크한 곳을 더 간결하게 고쳐줘']
    : ws.job
      ? ['이 공고에 맞게 고칠 곳을 찾아줘', '공고 요구사항 중 이력서에 없는 걸 알려줘']
      : ['약한 문장을 찾아 다듬어줘', '성과가 드러나지 않는 문장을 알려줘'];
  const lastAssistant = [...ws.messages].reverse().find((m) => m.role === 'assistant');

  return (
    <aside className="dym-ai" aria-labelledby="chat-title" ref={root} data-open={open ? '' : undefined}>
      <div className="dym-ai__head">
        <h2 id="chat-title">AI 어시스턴트</h2>
        {ws.messages.length > 0 && (
          <button
            className="hk-btn hk-btn--icon hk-btn--sm"
            type="button"
            aria-label="새 대화"
            data-hk-tooltip=""
            disabled={ws.running}
            onClick={() => void newThread()}
          >
            <Icon name="plus" />
          </button>
        )}
        <button
          className="hk-btn hk-btn--icon hk-btn--sm dym-ai__toggle"
          type="button"
          aria-expanded={open}
          aria-controls="chat-log"
          aria-label={open ? '대화 접기' : '대화 펼치기'}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name={open ? 'chevron-down' : 'chevron-up'} />
        </button>
      </div>

      <div className="dym-ai__log" id="chat-log" role="log" aria-label="대화 내용" ref={log} tabIndex={-1}>
        {enabled.length === 0 && (
          <article className="hk-msg hk-msg--assistant" aria-label="어시스턴트 안내">
            <div className="hk-msg__body hk-prose">
              <p>아직 AI가 연결되지 않았습니다.</p>
              <p>
                <a href={href('settings')}>설정</a>에서 Claude Code, Codex, Kiro CLI 같은 구독 CLI나 API 키를 연결해 주세요.
              </p>
            </div>
          </article>
        )}
        {enabled.length > 0 && ws.messages.length === 0 && (
          <article className="hk-msg hk-msg--assistant" aria-label="어시스턴트 안내">
            <div className="hk-msg__body hk-prose">
              <p>고칠 문장을 눌러 체크하고 요청하세요.</p>
            </div>
          </article>
        )}
        {ws.messages.map((m) =>
          m.role === 'user' ? (
            <article key={m.id} className="hk-msg hk-msg--user" aria-label="내 메시지">
              <div className="hk-msg__body dym-pre">{m.content}</div>
              {m.checkedIds.length > 0 && (
                <p className="hk-msg__meta">
                  체크한 문장 {m.checkedIds.length}곳: {m.checkedIds.map((id) => short(ws.items.get(id)?.text ?? '삭제된 문장', 14)).join(', ')}
                </p>
              )}
            </article>
          ) : (
            <article key={m.id} className="hk-msg hk-msg--assistant" aria-label="어시스턴트 답변">
              <div className="hk-msg__body hk-prose">
                <p className="dym-pre">{m.content}</p>
                {m.questions.map((q) => (
                  <div key={q.question} className="dym-question">
                    <p>
                      <strong>{q.question}</strong>
                    </p>
                    {q.choices.length > 0 && (
                      <div className="hk-chips" role="group" aria-label="답 고르기">
                        {q.choices.map((c) => (
                          <button key={c} className="hk-chip" type="button" disabled={!canSend || m !== lastAssistant} onClick={() => answer(q.question, c)}>
                            {c}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <Coverage m={m} />
            </article>
          ),
        )}
        {ws.running && (
          <article className="hk-msg hk-msg--assistant" aria-label="어시스턴트 답변" aria-busy="true">
            <div className="hk-msg__body">
              <p className="hk-msg__status">
                <span className="hk-spinner" aria-hidden="true" />
                다듬는 중입니다
              </p>
            </div>
          </article>
        )}
        {canSend && (
          <div className="hk-chips" role="group" aria-label="추천 요청">
            {quick.map((q) => (
              <button key={q} className="hk-chip" type="button" onClick={() => submit(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="dym-ai__foot">
        <div className="hk-cluster dym-context" role="group" aria-label="AI에게 보낼 내용">
          <span className="hk-badge">이력서 전체</span>
          {ws.job && (
            <span className="hk-badge hk-badge--accent" title={ws.job.title}>
              공고: {short(ws.job.company, 12)}
            </span>
          )}
          {ws.checked.length > 0 && (
            <button
              className="hk-btn hk-btn--ghost hk-btn--sm dym-context__btn"
              type="button"
              title={ws.checked.map((c) => c.text).join('\n')}
              onClick={() => {
                setOpen(false);
                document.getElementById('notes-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            >
              체크 {ws.checked.length}곳{ws.checked.some((c) => c.comment) ? ' · 메모 있음' : ' · 메모 쓰기'}
            </button>
          )}
        </div>
        <form className="hk-composer" aria-label="메시지 보내기" onSubmit={onSubmit}>
          <label className="hk-visually-hidden" htmlFor="composer-input">
            메시지
          </label>
          <textarea
            ref={input}
            className="hk-composer__input"
            id="composer-input"
            name="message"
            rows={1}
            value={text}
            disabled={enabled.length === 0}
            placeholder="요청하기"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onFocus={() => setOpen(true)}
          />
          <div className="hk-composer__actions">
            {enabled.length > 1 ? (
              <>
                <button
                  className="hk-btn hk-btn--ghost hk-btn--sm"
                  type="button"
                  popoverTarget="provider-menu"
                  aria-haspopup="menu"
                  aria-expanded="false"
                  aria-label={`AI 제공자: ${chosenLabel}`}
                >
                  {chosenLabel}
                  <Icon name="chevron-down" small />
                </button>
                <div className="hk-menu" id="provider-menu" popover="auto" role="menu" aria-label="AI 제공자">
                  {enabled.map((p) => (
                    <button
                      key={p.id}
                      className="hk-menu__item"
                      type="button"
                      role="menuitemradio"
                      aria-checked={p.id === chosen}
                      onClick={() => setProviderId(p.id)}
                    >
                      {p.id === chosen ? <Icon name="check" small /> : <span className="dym-menu-gap" aria-hidden="true" />}
                      {p.label}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <span className="hk-composer__hint">{enabled.length ? chosenLabel : 'Enter 전송 · Shift+Enter 줄바꿈'}</span>
            )}
            <button
              className="hk-btn hk-btn--icon hk-btn--sm hk-btn--primary"
              type="submit"
              aria-label="보내기"
              aria-busy={ws.running || undefined}
              disabled={!canSend || !text.trim()}
            >
              <Icon name="arrow-up" />
            </button>
          </div>
        </form>
      </div>
    </aside>
  );
}
