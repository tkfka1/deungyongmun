import type { RestoredDraft } from '../../shared/preparation';
import { request } from '../api';

type DraftAction = 'checkpoint' | 'save' | 'pdf' | 'inspect';

/** 서버가 재시작되거나 미리보기가 만료되어도 같은 임시 저장본 위에서만 한 번 재시도한다. */
export function draftSession(url: string, initial: string) {
  let token = initial;
  let closed = false;
  const release = (key: string) => void request(`${url}/preview/${key}`, { method: 'DELETE' }).catch(() => {});
  async function post(action: DraftAction, data: object, revision?: string, signal?: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      if (closed) throw new Error('초안이 닫혔습니다.');
      const key = token;
      const pdf = action === 'pdf';
      const res = await fetch(pdf ? `${url}/preview/${key}/pdf` : `${url}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pdf ? data : { ...data, token: key }),
        signal,
      });
      if (res.status === 401) window.location.href = '/login';
      if (res.ok) return res;
      const body = await res.json().catch(() => null);
      if (res.status !== 409 || !body?.expired || !revision || attempt || closed) throw new Error(body?.error ?? '초안을 처리하지 못했습니다.');
      if (key !== token) continue;
      const fresh = await request<RestoredDraft>(`${url}/restore`, { method: 'POST', body: '{}', signal });
      if (closed || fresh.revision !== revision || token !== key) release(fresh.preview.token);
      else token = fresh.preview.token;
      if (fresh.revision !== revision) throw new Error('임시 저장한 초안이 변경되었습니다. 최신 초안을 다시 확인해 주세요.');
    }
  }
  return {
    post,
    connect() {
      closed = false;
      return () => {
        closed = true;
        // 개발 모드에서 같은 세션이 바로 다시 연결되면 미리보기를 유지한다.
        queueMicrotask(() => {
          if (closed) release(token);
        });
      };
    },
  };
}
