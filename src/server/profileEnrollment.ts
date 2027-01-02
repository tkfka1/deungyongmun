import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { ProfileColor } from './profiles.js';

export interface ProfilePlan {
  id: string;
  name: string;
  color: ProfileColor;
  pinHash: string | null;
  sourceId?: string;
}

interface Enrollment {
  plan: ProfilePlan;
  ticket: string;
  expires: number;
  connected: boolean;
}

const cookie = 'dym_enrollment';
const lifetime = 15 * 60;

// 승인 대기는 프로필 목록이나 디스크에 기록하지 않는다. 브라우저에는 임의의 일회용 표만 둔다.
export class ProfileEnrollments {
  private entries = new Map<string, Enrollment>();

  private purge() {
    for (const [id, entry] of this.entries) if (entry.expires <= Date.now()) this.entries.delete(id);
  }

  clear() {
    this.entries.clear();
  }

  get(c: Context) {
    this.purge();
    const ticket = getCookie(c, cookie);
    if (!ticket) return;
    const entry = this.entries.get(ticket.split('.')[0]!);
    return entry?.ticket === ticket ? entry : undefined;
  }

  // 단일 계정의 로그인된 Muse 승인 화면에서만 조회한다. 생성·취소·완료용 표는 원래 브라우저에 남긴다.
  pending() {
    this.purge();
    return [...this.entries.values()].filter((entry) => !entry.connected).map((entry) => entry.plan);
  }

  discard(c: Context) {
    const entry = this.get(c);
    if (entry) this.entries.delete(entry.plan.id);
    if (getCookie(c, cookie)) deleteCookie(c, cookie, { path: '/' });
  }

  start(c: Context, plan: ProfilePlan) {
    this.purge();
    if (this.entries.size >= 32 || this.entries.has(plan.id)) return;
    const ticket = `${plan.id}.${randomBytes(32).toString('base64url')}`;
    const entry = { plan, ticket, connected: false, expires: Date.now() + lifetime * 1000 };
    this.entries.set(plan.id, entry);
    setCookie(c, cookie, ticket, {
      httpOnly: true,
      path: '/',
      sameSite: 'Lax',
      secure: c.req.header('x-forwarded-proto') === 'https' || c.req.url.startsWith('https:'),
      maxAge: lifetime,
    });
    return entry;
  }

  // 승인 코드 발급 뒤에 취소하거나 만료된 요청, 중복 교환은 프로필을 만들 수 없다.
  complete(id: string, persist: (plan: ProfilePlan) => void) {
    this.purge();
    const entry = this.entries.get(id);
    if (!entry || entry.connected) return false;
    persist(entry.plan);
    entry.connected = true;
    return true;
  }
}

export function enrollmentView({ plan }: Enrollment, issuer: string, mcpUrl: string) {
  const { id, name, color, sourceId } = plan;
  return { id, name, color, issuer, mcpUrl, copy: !!sourceId };
}
