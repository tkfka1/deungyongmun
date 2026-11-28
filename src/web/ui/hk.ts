// hkaiservice의 hk.js(셸 동작) 연결. hk.js는 처음 실행될 때 화면에 있는 셸을 찾으므로
// React가 셸을 그린 뒤에 불러온다 (App의 첫 effect).

export interface HkApi {
  version: string;
  initTabs(root?: ParentNode): void;
  initMenus(root?: ParentNode): void;
  openDialog(d: HTMLDialogElement): void;
  announce(text: string): void;
  toast(message: string, opts?: { duration?: number; closeLabel?: string }): () => void;
  theme: { get(): 'light' | 'dark'; set(t: 'light' | 'dark' | null): void };
  openDrawer(): void;
  closeDrawer(): void;
  setChatOpen(open: boolean): void;
  expandSheet(): void;
  collapseSheet(): void;
  scrollChatToEnd(): void;
}

declare global {
  interface Window {
    HK?: HkApi;
  }
}

let loading: Promise<HkApi> | null = null;

/** hk.js를 한 번만 불러오고 window.HK를 돌려준다. */
export function loadHk(): Promise<HkApi> {
  loading ??= import('hkaiservice/hk.js').then(() => window.HK!);
  return loading;
}

/** hk.js가 아직 없으면 불러온 뒤 실행한다. */
export function withHk(fn: (hk: HkApi) => void): void {
  if (window.HK) fn(window.HK);
  else void loadHk().then(fn);
}

export const toast = (message: string) => withHk((hk) => hk.toast(message));
export const announce = (text: string) => withHk((hk) => hk.announce(text));
