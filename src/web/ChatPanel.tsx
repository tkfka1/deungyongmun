import type { Checked } from './ResumeView';

export function ChatPanel({ checked }: { checked: Checked[] }) {
  return (
    <aside className="chat">
      <header>
        AI 어시스턴트
        <span className="model">연결 안 됨</span>
      </header>
      <div className="messages">
        <div className="msg assistant">
          AI 연결은 다음 단계에서 붙습니다. 지금은 가운데 이력서에서 고칠 문장을 체크하고 메모를 남겨 둘 수 있습니다. 연결되면 체크한 문장과 메모가 이 채팅으로 함께
          전달됩니다.
        </div>
      </div>
      <div className="composer">
        <div className="context">
          {checked.length > 0 ? <span className="chip">📄 이력서 전체</span> : null}
          {checked.map((c) => (
            <span key={c.itemId} className="chip selected" title={c.comment ? `메모: ${c.comment}` : c.text}>
              ✓ {c.text.length > 18 ? `${c.text.slice(0, 18)}…` : c.text}
              {c.comment ? ' ✎' : ''}
            </span>
          ))}
        </div>
        <textarea disabled placeholder="AI 연결 후 사용할 수 있습니다" />
        <div className="send">
          <span>{checked.length ? `체크 ${checked.length}곳이 함께 전달됩니다` : '체크한 문장이 없습니다'}</span>
          <button className="btn primary" disabled>
            보내기
          </button>
        </div>
      </div>
    </aside>
  );
}
