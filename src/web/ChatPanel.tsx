import { useEffect, useMemo, useRef, useState } from 'react';
import type { Message } from './aiApi';
import type { Workspace } from './workspace';

const STATUS_LABEL = { edited: '반영', cited: '이미 있음', missing: '이력서에 없음' } as const;

function Coverage({ m }: { m: Message }) {
  const [open, setOpen] = useState(false);
  if (!m.coverage.length) return null;
  const missing = m.coverage.filter((c) => c.status === 'missing').length;
  return (
    <div className="coverage">
      <button className="link" onClick={() => setOpen(!open)}>
        공고 요구사항 {m.coverage.length}개 · 이력서에 없음 {missing}개 {open ? '▴' : '▾'}
      </button>
      {open && (
        <ul>
          {m.coverage.map((c, i) => (
            <li key={i} className={`cov-${c.status}`}>
              <span>{STATUS_LABEL[c.status]}</span> {c.requirement}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ChatPanel({ ws, active, onOpenSettings }: { ws: Workspace; active: boolean; onOpenSettings: () => void }) {
  const [text, setText] = useState('');
  const enabled = useMemo(() => ws.providers.filter((p) => p.enabled), [ws.providers]);
  const defaultId = ws.providers.find((p) => p.isDefault && p.enabled)?.id ?? enabled[0]?.id ?? '';
  const [providerId, setProviderId] = useState('');
  const chosen = enabled.some((p) => p.id === providerId) ? providerId : defaultId;
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [ws.messages.length, ws.running]);

  const submit = (message: string) => {
    if (!message.trim() || ws.running || !ws.record) return;
    ws.send(message.trim(), chosen || undefined);
    setText('');
  };

  const answer = (question: string, choice: string) => submit(`질문: ${question}\n답: ${choice}`);
  const quick = ws.checked.length
    ? ['체크한 곳을 공고에 맞게 다듬어줘', '체크한 곳을 더 간결하게']
    : ws.job
      ? ['이 공고에 맞게 고칠 곳을 찾아줘', '공고 요구사항 중 이력서에 없는 걸 알려줘']
      : ['약한 문장을 찾아 다듬어줘'];
  const lastAssistant = [...ws.messages].reverse().find((m) => m.role === 'assistant');

  return (
    <aside className="chat">
      <header>
        AI 어시스턴트
        {enabled.length > 0 ? (
          <select className="model" value={chosen} onChange={(e) => setProviderId(e.target.value)} aria-label="AI 제공자">
            {enabled.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        ) : (
          <button className="model" onClick={onOpenSettings}>
            연결하기
          </button>
        )}
      </header>
      <div className="messages">
        {!active && <div className="msg assistant muted">이력서 탭에서 AI와 함께 이력서를 다듬을 수 있습니다.</div>}
        {active && enabled.length === 0 && (
          <div className="msg assistant">
            아직 AI가 연결되지 않았습니다. <button className="link" onClick={onOpenSettings}>설정</button>에서 Claude Code, Codex, Gemini CLI 같은 구독
            CLI나 API 키를 연결하세요.
          </div>
        )}
        {active && enabled.length > 0 && ws.messages.length === 0 && (
          <div className="msg assistant">
            가운데 이력서에서 고칠 문장을 눌러 체크하고 메모를 남긴 뒤 요청하세요. 체크하지 않으면 AI가 고칠 곳을 고릅니다. 제안은 가운데에 표시되고, 수락해야
            이력서가 바뀝니다.
          </div>
        )}
        {active &&
          ws.messages.map((m) => (
            <div key={m.id} className={`msg ${m.role}`}>
              {m.role === 'user' && m.checkedIds.length > 0 && (
                <div className="refs">
                  {m.checkedIds.map((id) => (
                    <span key={id} className="chip selected">
                      ✓ {(ws.items.get(id)?.text ?? id).slice(0, 14)}…
                    </span>
                  ))}
                </div>
              )}
              <div className="msg-text">{m.content}</div>
              {m.role === 'assistant' && m.questions.length > 0 && (
                <div className="asks">
                  {m.questions.map((q, i) => (
                    <div key={i} className="ask">
                      {q.question}
                      {q.choices.length > 0 && (
                        <div className="opts">
                          {q.choices.map((c) => (
                            <button key={c} disabled={ws.running || m !== lastAssistant} onClick={() => answer(q.question, c)}>
                              {c}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {m.role === 'assistant' && <Coverage m={m} />}
            </div>
          ))}
        {ws.running && <div className="msg assistant muted">AI가 이력서를 읽고 있습니다… (CLI 제공자는 1~2분 걸릴 수 있습니다)</div>}
        <div ref={bottom} />
      </div>
      <div className="composer">
        {active && (
          <div className="context">
            <span className="chip">📄 이력서 전체</span>
            {ws.job && <span className="chip job">🎯 {ws.job.company}</span>}
            {ws.checked.map((c) => (
              <span key={c.itemId} className="chip selected" title={c.comment ? `메모: ${c.comment}` : c.text}>
                ✓ {c.text.length > 16 ? `${c.text.slice(0, 16)}…` : c.text}
                {c.comment ? ' ✎' : ''}
              </span>
            ))}
          </div>
        )}
        {active && enabled.length > 0 && !ws.running && (
          <div className="quick">
            {quick.map((q) => (
              <button key={q} onClick={() => submit(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
        <textarea
          value={text}
          disabled={!active || enabled.length === 0 || ws.running}
          placeholder={active ? '요청하거나 질문하세요 (Enter 보내기, Shift+Enter 줄바꿈)' : ''}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit(text);
            }
          }}
        />
        <div className="send">
          <span>
            {active
              ? `보낼 내용: 이력서${ws.job ? ', 공고' : ''}${ws.checked.length ? `, 체크 ${ws.checked.length}곳` : ''} → ${enabled.find((p) => p.id === chosen)?.label ?? '없음'}`
              : ''}
          </span>
          <span className="send-actions">
            {active && ws.messages.length > 0 && (
              <button className="btn" disabled={ws.running} onClick={() => window.confirm('대화와 처리하지 않은 제안을 지울까요?') && ws.clearThread()}>
                새 대화
              </button>
            )}
            <button className="btn primary" disabled={!active || !text.trim() || ws.running || enabled.length === 0} onClick={() => submit(text)}>
              보내기
            </button>
          </span>
        </div>
      </div>
    </aside>
  );
}
