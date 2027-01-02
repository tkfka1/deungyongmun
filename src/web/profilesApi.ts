// 프로필 API (서버 src/server/profiles.ts)

export type ProfileColor = 'crimson' | 'gold' | 'jade' | 'azure' | 'violet' | 'ember';

export interface Profile {
  id: string;
  name: string;
  color: ProfileColor;
  locked: boolean;
  main: boolean;
}

export interface MuseEnrollment extends Pick<Profile, 'id' | 'name' | 'color'> {
  issuer: string;
  mcpUrl: string;
  copy: boolean;
}

export interface ProfilesState {
  museRequired?: boolean;
  museAvailable?: boolean;
  enrollment?: MuseEnrollment;
  museSetup?: 'pending' | 'seen';
  profiles: Profile[];
  current: string | null;
  colors: ProfileColor[];
}

export const COLOR_LABEL: Record<ProfileColor, string> = {
  crimson: '주홍',
  gold: '금',
  jade: '옥',
  azure: '청',
  violet: '자주',
  ember: '주황',
};

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/profiles${path}`, {
    method,
    signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    window.location.href = '/login';
    throw new Error('로그인이 필요합니다.');
  }
  const data = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (!res.ok) throw Object.assign(new Error((data as { error?: string } | undefined)?.error ?? `요청 실패 (${res.status})`), { status: res.status });
  return data as T;
}

export const profilesApi = {
  state: () => call<ProfilesState>('GET', ''),
  enroll: (body: { name: string; color?: ProfileColor; pin?: string; sourceId?: string }) => call<MuseEnrollment>('POST', '/enrollment', body),
  finishEnrollment: (id: string, signal: AbortSignal) => call<{ connected: boolean }>('POST', `/enrollment/${encodeURIComponent(id)}/finish`, {}, signal),
  cancelEnrollment: (id: string) => call<void>('DELETE', `/enrollment/${encodeURIComponent(id)}`),
  create: (body: { name: string; color: ProfileColor; pin?: string }) => call<Profile>('POST', '', body),
  select: (id: string, pin?: string) => call<{ current: string }>('POST', `/${encodeURIComponent(id)}/select`, pin ? { pin } : {}),
  copy: (id: string, body: { name: string; pin?: string }) => call<Profile>('POST', `/${encodeURIComponent(id)}/copy`, body),
  leave: () => call<void>('POST', '/leave'),
  update: (id: string, body: { name?: string; color?: ProfileColor; pin?: string | null; currentPin?: string }) =>
    call<Profile>('PATCH', `/${encodeURIComponent(id)}`, body),
  remove: (id: string, pin?: string) => call<void>('DELETE', `/${encodeURIComponent(id)}`, pin ? { pin } : {}),
};

/** 프로필 이름의 첫 글자 (아바타에 쓴다) */
export const initial = (name: string) => Array.from(name.trim())[0] ?? '?';
