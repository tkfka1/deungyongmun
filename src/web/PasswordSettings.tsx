import { useState, type FormEvent } from 'react';
import { ErrorBanner } from './ui/parts';
import { toast } from './ui/hk';

export function PasswordSettings() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (next !== confirm) {
      setError('새 비밀번호가 서로 다릅니다.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const res = await fetch('/api/account/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      if (res.status === 401) {
        window.location.assign('/login');
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(body?.error ?? '비밀번호를 변경하지 못했습니다.');
        return;
      }
      setCurrent('');
      setNext('');
      setConfirm('');
      toast('비밀번호를 변경했습니다.');
    } catch {
      setError('서버에 연결하지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="hk-panel" aria-labelledby="s-account">
      <h2 className="hk-panel__title" id="s-account">
        로그인 계정
      </h2>
      <form className="hk-stack" onSubmit={(event) => void save(event)}>
        <div className="hk-field">
          <label className="hk-label" htmlFor="account-current">
            현재 비밀번호
          </label>
          <input
            id="account-current"
            className="hk-input"
            type="password"
            autoComplete="current-password"
            required
            maxLength={256}
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
        </div>
        <div className="hk-field">
          <label className="hk-label" htmlFor="account-next">
            새 비밀번호
          </label>
          <input
            id="account-next"
            className="hk-input"
            type="password"
            autoComplete="new-password"
            required
            minLength={4}
            maxLength={256}
            value={next}
            onChange={(event) => setNext(event.target.value)}
          />
        </div>
        <div className="hk-field">
          <label className="hk-label" htmlFor="account-confirm">
            새 비밀번호 확인
          </label>
          <input
            id="account-confirm"
            className="hk-input"
            type="password"
            autoComplete="new-password"
            required
            minLength={4}
            maxLength={256}
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
          />
        </div>
        {error && <ErrorBanner message={error} onClose={() => setError(null)} />}
        <div>
          <button className="hk-btn hk-btn--primary" type="submit" disabled={saving}>
            {saving ? '변경 중…' : '비밀번호 변경'}
          </button>
        </div>
      </form>
    </section>
  );
}
