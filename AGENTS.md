# AGENTS.md: 등용문

웹 화면은 `src/web/`(React)에 있습니다. 공용 UI 부품(아이콘, 대화상자, 배너, 이력서 미리보기, 해시 주소)은 `src/web/ui/`에, 앱 전용 스타일은 `src/web/styles.css`(클래스 접두사 `dym-`, 토큰만 사용)에 둡니다. 커밋 전에 `npm run typecheck && npm test && npm run build`를 실행합니다.

<!-- hkaiservice: paste this block into your app's AGENTS.md (or CLAUDE.md). Keep it short; it is always loaded. -->
## UI: hkaiservice design system

This app uses the hkaiservice design system. Explore the project first, then read these files before writing or changing UI. Prefer them over memory.

- Spec and rules: `node_modules/hkaiservice/DESIGN.md` (the brief; do not invent a new look)
- Shell contract: `node_modules/hkaiservice/docs/shell.md` · start new screens from `node_modules/hkaiservice/examples/starter.html`
- Components: `node_modules/hkaiservice/docs/components/{button,form,nav,card-list,table,feedback,overlays,tabs,chat}.md`
- Page recipes: `node_modules/hkaiservice/docs/patterns/{page,settings,list-detail,ai-chat}.md`
- Tokens: `node_modules/hkaiservice/docs/tokens.md` (`--hk-*` CSS variables)

Hard rules:

- Every page uses the shell: `.hk-sidebar` (nav only) | `.hk-main` (content in `.hk-content`) | `.hk-chat` (assistant). Mobile: hamburger drawer, chat docked at the bottom. No top navbar, no second chat surface.
- Only `var(--hk-*)` for color, spacing, type, radius, shadow, motion. Missing value: ask, do not inline hex/px colors.
- Use existing `.hk-*` classes and `data-hk-*` hooks; check the component doc before inventing markup.
- One `.hk-btn--primary` per view. No gradients, glass, emoji icons, nested cards, ALL-CAPS labels, or marketing sections.
- Korean UI copy: 합니다체, labels that name the action (「변경 사항 저장」, not 「확인」), errors say what failed and what to do.
- Check results at 1440px and 390px wide, light and dark.

For step-by-step procedures (build a screen, review against the system) use the `hkaiservice` skill if installed.
<!-- /hkaiservice -->
