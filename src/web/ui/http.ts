// 모든 API 요청에서 「프로필을 먼저 골라 주세요」(409 profile_required)를 받으면 프로필 고르기로 보낸다.
// 다른 탭에서 프로필을 지웠거나 쿠키가 만료됐을 때 생긴다.
export function installProfileGuard() {
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const res = await original(input, init);
    if (res.status === 409 && String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).includes('/api/')) {
      const body = (await res
        .clone()
        .json()
        .catch(() => null)) as { code?: string } | null;
      if (body?.code === 'profile_required') window.dispatchEvent(new CustomEvent('dym:profile-required'));
    }
    return res;
  };
}
