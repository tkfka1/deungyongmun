import { useCallback, useEffect, useState } from 'react';
import {
  type DeliverySummary,
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_EVENTS,
  type WebhookEventName,
  type WebhookProvider,
  type WebhookSummary,
} from '../shared/integrations.js';
import { api } from './api';
import { CopyField } from './ui/CopyField';
import { useDialogs } from './ui/dialogs';
import { toast } from './ui/hk';

const dateTime = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
const deliveryLabels = { pending: '전송 대기 중', delivered: '전송 성공', failed: '전송 실패' };

function DeliveryStatus({ delivery }: { delivery: DeliverySummary }) {
  return (
    <span className={`hk-text-ui ${delivery.state === 'delivered' ? 'hk-text-success' : delivery.state === 'failed' ? 'hk-text-danger' : 'hk-text-muted'}`}>
      {deliveryLabels[delivery.state]}
      {delivery.status !== null && ` · HTTP ${delivery.status}`}
    </span>
  );
}

function DeliveryList({
  webhook,
  onLatest,
  refresh,
}: {
  webhook: WebhookSummary;
  onLatest: (id: string, delivery: DeliverySummary | null) => void;
  refresh: number;
}) {
  const [items, setItems] = useState<DeliverySummary[]>();
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState<string>();
  const [error, setError] = useState('');
  const id = webhook.id;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Queued deliveries and refresh actions restart polling.
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;

    async function load() {
      try {
        const next = await api.webhookDeliveries(id);
        if (disposed) return;
        setItems(next);
        onLatest(id, next[0] ?? null);
        if (next.some((row) => row.state === 'pending') && polls++ < 12) timer = setTimeout(() => void load(), 1600);
      } catch (err) {
        if (!disposed) setError((err as Error).message);
      }
    }

    setError('');
    void load();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [id, refresh, attempt, onLatest]);

  async function retry(delivery: DeliverySummary) {
    if (retrying) return;
    setRetrying(delivery.id);
    setError('');
    try {
      await api.retryWebhookDelivery(id, delivery.id);
      setAttempt((previous) => previous + 1);
      toast('웹훅을 다시 보내도록 요청했습니다.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRetrying(undefined);
    }
  }

  return (
    <div className="hk-stack dym-webhook-deliveries">
      <div>
        <button className="hk-btn hk-btn--sm hk-btn--ghost" type="button" onClick={() => setAttempt((previous) => previous + 1)}>
          전송 내역 새로고침
        </button>
      </div>
      {!items && !error && (
        <p className="hk-text-ui hk-text-muted" role="status">
          전송 내역을 불러오는 중입니다.
        </p>
      )}
      {items?.length === 0 && <p className="hk-text-ui hk-text-muted">아직 전송 내역이 없습니다.</p>}
      {Boolean(items?.length) && (
        <ul className="hk-list" aria-label="웹훅 전송 내역">
          {items?.map((delivery) => (
            <li className="hk-list__item" key={delivery.id}>
              <div className="hk-list__main">
                <span className="hk-list__title">{delivery.event === 'webhook.test' ? '연결 테스트' : WEBHOOK_EVENT_LABELS[delivery.event]}</span>
                <DeliveryStatus delivery={delivery} />
                <span className="hk-list__meta">
                  <time dateTime={delivery.updatedAt}>{dateTime.format(new Date(delivery.updatedAt))}</time>
                  {delivery.attempts > 0 && ` · 시도 ${delivery.attempts}회`}
                </span>
              </div>
              {webhook.enabled && delivery.state === 'failed' && (delivery.event === 'webhook.test' || webhook.events.includes(delivery.event)) && (
                <button className="hk-btn hk-btn--ghost hk-btn--sm" type="button" disabled={Boolean(retrying)} onClick={() => void retry(delivery)}>
                  재전송
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="hk-text-ui hk-text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const providers = {
  standard: { label: '직접 연결', help: '알림을 받을 서버의 URL을 입력하세요. 저장하면 수신 서버에서 사용할 서명 키가 발급됩니다.' },
  grok: { label: 'Grok Bot', help: 'Grok 루틴의 POST to에서 받은 URL과 키를 입력하세요.' },
  paseo: { label: 'Paseo Hub', help: 'Paseo Hub에서 발급한 트리거 URL과 Bearer 키를 입력하세요.' },
  // 에이전트가 MCP로 연결한 알림. 화면에서 새로 추가하지는 않는다.
  bearer: { label: 'Bearer 웹훅', help: '' },
  discord: { label: 'Discord', help: '' },
};

type WebhookDraft = { id?: string; name: string; url: string; events: WebhookEventName[]; provider: WebhookProvider; key: string };

export function WebhookSettings() {
  const dialogs = useDialogs();
  const [hooks, setHooks] = useState<WebhookSummary[]>();
  const [draft, setDraft] = useState<WebhookDraft | null>(null);
  const [details, setDetails] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [refreshHistory, setRefreshHistory] = useState(0);
  const [error, setError] = useState('');

  // biome-ignore lint/correctness/useExhaustiveDependencies: loadAttempt starts a new request after a load failure.
  useEffect(() => {
    let active = true;
    setError('');
    void api.webhooks().then(
      (items) => {
        if (active) setHooks(items);
      },
      (err: Error) => {
        if (active) setError(err.message);
      },
    );
    return () => {
      active = false;
    };
  }, [loadAttempt]);

  const onLatest = useCallback((id: string, lastDelivery: DeliverySummary | null) => {
    setHooks((current) => current?.map((hook) => (hook.id === id ? { ...hook, lastDelivery } : hook)));
  }, []);

  async function run(work: () => Promise<void>) {
    if (working) return;
    setWorking(true);
    setError('');
    try {
      await work();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setWorking(false);
    }
  }

  function store(hook: WebhookSummary) {
    setHooks((current) =>
      current?.some((item) => item.id === hook.id) ? current.map((item) => (item.id === hook.id ? hook : item)) : [...(current ?? []), hook],
    );
  }

  function save() {
    if (!draft?.name.trim() || !draft.url.trim() || !draft.events.length) return;
    const { id, name, url, events, provider, key } = draft;
    if (!id && provider !== 'standard' && !key.trim()) return;
    void run(async () => {
      const values = { name: name.trim(), url: url.trim(), events };
      const auth = provider !== 'standard' && key.trim() ? { secret: key.trim() } : {};
      if (id) store(await api.updateWebhook(id, { ...values, ...auth }));
      else {
        const issued = await api.createWebhook({ ...values, ...auth, provider });
        store(issued.webhook);
        if (issued.secret && provider === 'standard') setSecret({ id: issued.webhook.id, value: issued.secret });
      }
      setDraft(null);
      toast(id ? '웹훅을 수정했습니다.' : '웹훅을 추가하고 연결 테스트를 보냈습니다. 테스트가 성공하면 알림을 받습니다.');
    });
  }

  function sendTest(hook: WebhookSummary) {
    void run(async () => {
      await api.testWebhook(hook.id);
      setDetails(hook.id);
      setRefreshHistory((previous) => previous + 1);
      toast('테스트 전송을 요청했습니다.');
    });
  }

  async function remove(hook: WebhookSummary) {
    const confirmed = await dialogs.confirm({
      title: '웹훅을 삭제할까요?',
      body: `「${hook.name}」의 연결과 전송 내역을 삭제합니다.`,
      action: '웹훅 삭제',
      danger: true,
    });
    if (!confirmed) return;
    await run(async () => {
      await api.deleteWebhook(hook.id);
      setHooks((current) => current?.filter((item) => item.id !== hook.id));
      if (details === hook.id) setDetails(null);
      if (secret?.id === hook.id) setSecret(null);
      if (draft?.id === hook.id) setDraft(null);
      toast('웹훅을 삭제했습니다.');
    });
  }

  function editor() {
    if (!draft) return null;
    return (
      <form
        className="hk-stack"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        {!draft.id && (
          <label className="hk-field">
            <span className="hk-label">에이전트</span>
            <select
              className="hk-input"
              value={draft.provider}
              disabled={working}
              onChange={(event) => setDraft({ ...draft, provider: event.target.value as WebhookProvider, key: '' })}
            >
              <option value="standard">{providers.standard.label}</option>
              <option value="grok">{providers.grok.label}</option>
              <option value="paseo">{providers.paseo.label}</option>
            </select>
          </label>
        )}
        {!draft.id && <p className="hk-text-ui hk-text-muted">{providers[draft.provider].help}</p>}
        <label className="hk-field">
          <span className="hk-label">웹훅 이름</span>
          <input
            className="hk-input"
            maxLength={80}
            required
            disabled={working}
            value={draft.name}
            placeholder="예: 알림 에이전트"
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
        </label>
        <label className="hk-field">
          <span className="hk-label">웹훅 URL</span>
          <input
            className="hk-input"
            type="url"
            maxLength={2048}
            required
            disabled={working}
            value={draft.url}
            placeholder="https://"
            onChange={(event) => setDraft({ ...draft, url: event.target.value })}
          />
        </label>
        {draft.provider !== 'standard' && (
          <label className="hk-field">
            <span className="hk-label">웹훅 키</span>
            <input
              className="hk-input"
              type="password"
              autoComplete="new-password"
              maxLength={512}
              required={!draft.id}
              disabled={working}
              value={draft.key}
              onChange={(event) => setDraft({ ...draft, key: event.target.value })}
            />
            {draft.id && <span className="hk-help">키를 바꿀 때만 입력하세요.</span>}
          </label>
        )}
        <fieldset className="hk-fieldset" disabled={working}>
          <legend>받을 이벤트</legend>
          {WEBHOOK_EVENTS.map((event) => (
            <label className="hk-check" key={event}>
              <input
                type="checkbox"
                checked={draft.events.includes(event)}
                onChange={(change) =>
                  setDraft({ ...draft, events: change.target.checked ? [...draft.events, event] : draft.events.filter((name) => name !== event) })
                }
              />
              {WEBHOOK_EVENT_LABELS[event]}
            </label>
          ))}
        </fieldset>
        <div className="hk-cluster">
          <button
            className="hk-btn hk-btn--sm hk-btn--primary"
            type="submit"
            disabled={
              working || !draft.events.length || !draft.name.trim() || !draft.url.trim() || (!draft.id && draft.provider !== 'standard' && !draft.key.trim())
            }
          >
            웹훅 저장
          </button>
          <button
            className="hk-btn hk-btn--sm hk-btn--ghost"
            type="button"
            disabled={working}
            onClick={() => {
              setDraft(null);
              setError('');
            }}
          >
            취소
          </button>
        </div>
      </form>
    );
  }

  return (
    <section className="hk-panel hk-stack dym-settings__webhooks" aria-labelledby="s-webhooks">
      <h2 className="hk-panel__title" id="s-webhooks">
        알림 연결
      </h2>
      <p className="hk-text-ui hk-text-muted">이 프로필에서 선택한 변경이 생기면 등록한 에이전트로 알림을 보냅니다.</p>
      <details className="hk-text-ui dym-grok-guide">
        <summary>Grok Bot 자동 연결</summary>
        <ol className="hk-text-muted dym-connection-steps">
          <li>
            등용문에 연결된 Grok Bot에서 루틴의 웹훅 주소를 <code>prepare_grok_webhook</code>에 전달합니다.
          </li>
          <li>
            반환된 <code>senderSecret</code>을 루틴의 <code>set_sender_secret</code>으로 등록합니다.
          </li>
          <li>
            <code>replacementId</code>와 함께 <code>test_notification_webhook</code>(provider <code>grok</code>)을 호출해 수신을 확인합니다.
          </li>
        </ol>
      </details>
      {!hooks && !error && <span className="hk-skeleton dym-w-70" aria-hidden="true" />}
      {!hooks && error && (
        <div>
          <button className="hk-btn hk-btn--sm" type="button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
            다시 시도
          </button>
        </div>
      )}
      {hooks?.length === 0 && !draft && <p className="hk-text-ui hk-text-muted">등록한 웹훅이 없습니다.</p>}
      {hooks && draft && !draft.id && editor()}
      {Boolean(hooks?.length) && (
        <ul className="hk-list" aria-label="웹훅 목록">
          {hooks?.map((hook) => (
            <li className="hk-list__item dym-webhook-row" key={hook.id}>
              <div className="hk-cluster">
                <span className="hk-list__title dym-connection-wrap">{hook.name}</span>
                <span className={`hk-badge${hook.enabled ? ' hk-badge--success' : ''}`}>{hook.enabled ? '사용 중' : '일시중지'}</span>
                <span className="hk-list__meta">{hook.id.startsWith('sub_') ? 'MCP 구독' : providers[hook.provider ?? 'standard'].label}</span>
              </div>
              <p className="hk-list__meta dym-connection-wrap">{hook.url}</p>
              <p className="hk-list__meta">{hook.events.map((event) => WEBHOOK_EVENT_LABELS[event]).join(' · ')}</p>
              {hook.lastDelivery && <DeliveryStatus delivery={hook.lastDelivery} />}
              {secret?.id === hook.id && (
                <div className="hk-stack">
                  <CopyField label="서명 키" value={secret.value} action="키 복사" copied="서명 키를 복사했습니다." />
                  <p className="hk-text-ui hk-text-muted">수신 서버의 서명 검증에 사용할 키입니다. 이 화면에서 한 번만 표시됩니다.</p>
                  <div>
                    <button className="hk-btn hk-btn--sm" type="button" onClick={() => setSecret(null)}>
                      완료
                    </button>
                  </div>
                </div>
              )}
              {draft?.id === hook.id ? (
                editor()
              ) : (
                <div className="hk-cluster">
                  <button
                    className="hk-btn hk-btn--sm"
                    type="button"
                    disabled={working || !hook.enabled}
                    aria-label={`${hook.name} 테스트 전송`}
                    onClick={() => sendTest(hook)}
                  >
                    테스트 전송
                  </button>
                  <button
                    className="hk-btn hk-btn--sm hk-btn--ghost"
                    type="button"
                    aria-expanded={details === hook.id}
                    aria-label={`${hook.name} 전송 내역`}
                    onClick={() => setDetails(details === hook.id ? null : hook.id)}
                  >
                    전송 내역
                  </button>
                  {!hook.id.startsWith('sub_') && (
                    <button
                      className="hk-btn hk-btn--sm hk-btn--ghost"
                      type="button"
                      disabled={working || draft !== null}
                      aria-label={`${hook.name} 수정`}
                      onClick={() => {
                        setDraft({ id: hook.id, name: hook.name, url: hook.url, events: hook.events, provider: hook.provider ?? 'standard', key: '' });
                        setError('');
                      }}
                    >
                      수정
                    </button>
                  )}
                  <button
                    className="hk-btn hk-btn--sm hk-btn--ghost"
                    type="button"
                    disabled={working}
                    aria-label={`${hook.name} ${hook.enabled ? '일시중지' : '다시 켜기'}`}
                    onClick={() =>
                      void run(async () => {
                        store(await api.updateWebhook(hook.id, { enabled: !hook.enabled }));
                      })
                    }
                  >
                    {hook.enabled ? '일시중지' : '다시 켜기'}
                  </button>
                  <button
                    className="hk-btn hk-btn--sm hk-btn--ghost"
                    type="button"
                    disabled={working}
                    aria-label={`${hook.name} 삭제`}
                    onClick={() => void remove(hook)}
                  >
                    삭제
                  </button>
                </div>
              )}
              {details === hook.id && <DeliveryList webhook={hook} onLatest={onLatest} refresh={refreshHistory} />}
            </li>
          ))}
        </ul>
      )}
      {hooks && !draft && !secret && (
        <div>
          <button
            className="hk-btn hk-btn--sm"
            type="button"
            disabled={working}
            onClick={() => {
              setError('');
              setDraft({ name: '', url: '', events: [], provider: 'standard', key: '' });
            }}
          >
            웹훅 추가
          </button>
        </div>
      )}
      {error && (
        <p className="hk-text-ui hk-text-danger" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
