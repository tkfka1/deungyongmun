# AGENTS.md: 등용문

웹 화면은 `src/web/`(React)에 있습니다. 공용 UI 부품(아이콘, 대화상자, 배너, 이력서 미리보기, 해시 주소)은 `src/web/ui/`에, 앱 전용 스타일은 `src/web/styles.css`(클래스 접두사 `dym-`, 토큰만 사용)에 둡니다. 커밋 전에 `npm run typecheck && npm test && npm run build`를 실행합니다.

## UI: 登龍門 디자인

화면은 넷플릭스식 사용 흐름(프로필 고르기 → 상단 바 → 큰 배너와 가로 카드 줄)을 따르는 어두운 디자인입니다. 넷플릭스의 로고, 글꼴, 색은 쓰지 않습니다.

- 색, 그라데이션, 글꼴 값은 `src/web/theme.css`에만 토큰(`--dym-*`)으로 정합니다. 다른 파일은 `var(--dym-*)`, `var(--hk-*)`만 씁니다. `npm run check:ui`가 막습니다.
- 버튼, 입력칸, 대화상자, 배지, 채팅 메시지는 hkaiservice 컴포넌트(`.hk-*`)를 부품으로 씁니다. 토큰은 `theme.css`에서 登龍門 색으로 다시 정했습니다. 부품 마크업은 `node_modules/hkaiservice/docs/components/`를 따릅니다.
- 넷플릭스식 부품: `src/web/ui/browse.tsx`(가로 줄 `Row`, 이력서 썸네일 `PaperThumb`, 적합도 `Match`), `.dym-card`, `.dym-hero`, `.dym-play`, `.dym-ghost`, `.dym-modal`.
- 프로필: 서버 `src/server/profiles.ts`. 프로필마다 SQLite 파일이 따로이고, AI 연결 설정은 함께 씁니다.
- 이력서 종이(미리보기, PDF)는 밝게 둡니다.
- 문구는 합니다체, 버튼은 동작을 이름으로 씁니다. 이모지는 쓰지 않습니다.

## MCP connection: hkaimcp

This service connects to AI agents (Grok Bot, OpenAI dots, Meta Muse, Paseo, Codex, Claude Code) through hkaimcp.
Docs index: https://raw.githubusercontent.com/tkfka1/hkaimcp/main/llms.txt

- Installed from the GitHub Release URL in package.json, not npm (it is not on the registry). To upgrade, change the version in that URL:
  `npm i https://github.com/tkfka1/hkaimcp/releases/download/v0.4.0/hkaimcp-0.4.0.tgz`
- OAuth for MCP: `createOAuthServer` from `hkaimcp/oauth`. Do not write another authorization server.
- Notifications: `createNotifier` (`hkaimcp/notify`) per owner, and `registerNotificationTools` (`hkaimcp/mcp`) for the MCP tools. Never `fetch` a user-supplied URL.
  Check the URL when it is saved too. In tests, loopback is refused: pass `lookup` + `transport` options (see the template's test/helpers.ts).
- MCP tools: register read tools under the `read` scope and changes under `write`, with annotations.
- Reference implementation: the template at https://github.com/tkfka1/hkaimcp/tree/main/template (src/app.ts, src/mcp.ts, src/notify.ts).
