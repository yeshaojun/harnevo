/**
 * Harnevo 工作台样式表（Observatory Atelier · 精密实验观测台美学）。
 *
 * 设计语言：深邃炭墨曜石（默认）+ 暖纸宣墨（可一键切换），琥珀铜金主调配碧玉青与钴蓝状态点缀，
 * 零外部字体/CDN 强依赖，离线本地启动即可呈现精密仪器质感与细腻微交互。
 */

import { evalWorkbenchCss } from './eval-styles.js'
import { memoryWorkbenchCss } from './memory-styles.js'

export const workbenchCss = `
:root {
  --bg-canvas: #0b0d11;
  --bg-surface: #11141b;
  --bg-elevated: #161a24;
  --bg-hover: rgba(255, 255, 255, 0.045);
  --bg-active: rgba(224, 164, 88, 0.11);
  --bg-glass: rgba(17, 20, 27, 0.84);
  --bg-code: #0d1016;
  --bg-user-bubble: linear-gradient(135deg, rgba(224, 164, 88, 0.17), rgba(224, 164, 88, 0.08));

  --border-subtle: rgba(255, 255, 255, 0.075);
  --border-strong: rgba(255, 255, 255, 0.14);
  --border-accent: rgba(224, 164, 88, 0.42);

  --text-primary: #eceae4;
  --text-secondary: #a1a6b3;
  --text-muted: #6c7280;

  --accent: #e0a458;
  --accent-soft: rgba(224, 164, 88, 0.14);
  --accent-glow: rgba(224, 164, 88, 0.22);
  --success: #3ecf9c;
  --success-soft: rgba(62, 207, 156, 0.14);
  --info: #5da9e9;
  --info-soft: rgba(93, 169, 233, 0.14);
  --danger: #ef6461;
  --danger-soft: rgba(239, 100, 97, 0.14);
  --warning: #e8b35a;
  --warning-soft: rgba(232, 179, 90, 0.14);

  --shadow-card: 0 12px 36px rgba(0, 0, 0, 0.34), 0 1px 0 rgba(255, 255, 255, 0.04) inset;
  --shadow-composer: 0 20px 54px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.08);
  --ambient-top: radial-gradient(60% 42% at 50% 0%, rgba(224, 164, 88, 0.07), transparent 72%);
  --ambient-side: radial-gradient(45% 55% at 100% 100%, rgba(93, 169, 233, 0.05), transparent 72%);

  --font-display: "Instrument Serif", "Iowan Old Style", "Noto Serif SC", "Songti SC", Georgia, serif;
  --font-sans: "Plus Jakarta Sans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, sans-serif;
  --font-mono: "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;

  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-lg: 18px;
  --topbar-h: 54px;
  --sidebar-w: 272px;
  --inspector-w: 440px;
}

:root[data-theme="light"] {
  --bg-canvas: #f5f2eb;
  --bg-surface: #fbf9f4;
  --bg-elevated: #ffffff;
  --bg-hover: rgba(24, 26, 31, 0.045);
  --bg-active: rgba(184, 115, 36, 0.10);
  --bg-glass: rgba(251, 249, 244, 0.86);
  --bg-code: #f0ede6;
  --bg-user-bubble: linear-gradient(135deg, rgba(184, 115, 36, 0.14), rgba(184, 115, 36, 0.06));

  --border-subtle: rgba(24, 26, 31, 0.085);
  --border-strong: rgba(24, 26, 31, 0.16);
  --border-accent: rgba(184, 115, 36, 0.44);

  --text-primary: #1a1c20;
  --text-secondary: #525763;
  --text-muted: #828794;

  --accent: #b87324;
  --accent-soft: rgba(184, 115, 36, 0.12);
  --accent-glow: rgba(184, 115, 36, 0.18);
  --success: #1b8c64;
  --success-soft: rgba(27, 140, 100, 0.12);
  --info: #256fb2;
  --info-soft: rgba(37, 111, 178, 0.12);
  --danger: #c63f3d;
  --danger-soft: rgba(198, 63, 61, 0.12);
  --warning: #ad6d17;
  --warning-soft: rgba(173, 109, 23, 0.12);

  --shadow-card: 0 8px 28px rgba(32, 26, 18, 0.06), 0 1px 0 rgba(255, 255, 255, 0.8) inset;
  --shadow-composer: 0 18px 46px rgba(32, 26, 18, 0.10), 0 0 0 1px rgba(24, 26, 31, 0.08);
  --ambient-top: radial-gradient(60% 42% at 50% 0%, rgba(184, 115, 36, 0.07), transparent 72%);
  --ambient-side: radial-gradient(45% 55% at 100% 100%, rgba(37, 111, 178, 0.045), transparent 72%);
}

*, *::before, *::after {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  height: 100%;
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.62;
  -webkit-font-smoothing: antialiased;
  overflow: hidden;
}

body {
  background-image: var(--ambient-top), var(--ambient-side);
}

button, input, textarea {
  font: inherit;
  color: inherit;
}

button {
  cursor: pointer;
  border: none;
  background: transparent;
}

button:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

/* 自定义精致滚动条 */
::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
::-webkit-scrollbar-track {
  background: transparent;
}
::-webkit-scrollbar-thumb {
  background: var(--border-strong);
  border-radius: 999px;
}
::-webkit-scrollbar-thumb:hover {
  background: var(--text-muted);
}

/* 顶部导航栏 */
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100vw;
}

.topbar {
  height: var(--topbar-h);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 18px;
  background: var(--bg-glass);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border-bottom: 1px solid var(--border-subtle);
  z-index: 20;
}

.topbar-left, .topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-right: 6px;
}

.brand-mark {
  width: 28px;
  height: 28px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  background: linear-gradient(135deg, var(--accent), #8b5a22);
  color: #0b0d11;
  font-family: var(--font-mono);
  font-weight: 700;
  font-size: 13px;
  letter-spacing: -0.04em;
  box-shadow: 0 4px 14px var(--accent-glow);
}

.brand-name {
  font-family: var(--font-display);
  font-size: 21px;
  letter-spacing: 0.01em;
  line-height: 1;
  color: var(--text-primary);
}

.brand-tag {
  font-family: var(--font-mono);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--text-muted);
  padding: 2px 6px;
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  white-space: nowrap;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pill-mono {
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-muted);
  flex-shrink: 0;
}

.status-dot.ready {
  background: var(--success);
  box-shadow: 0 0 8px var(--success);
}

.status-dot.running {
  background: var(--accent);
  box-shadow: 0 0 10px var(--accent);
  animation: pulseDot 1.4s ease-in-out infinite;
}

.status-dot.error {
  background: var(--danger);
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background 150ms ease, color 150ms ease, border-color 150ms ease, transform 120ms ease;
}

.icon-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
  border-color: var(--border-strong);
}

.icon-btn.active {
  background: var(--bg-active);
  color: var(--accent);
  border-color: var(--border-accent);
}

.mobile-tabs {
  display: none;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  padding: 2px;
}

.mobile-tab {
  height: 26px;
  padding: 0 12px;
  border-radius: 999px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  flex-shrink: 0;
  transition: all 150ms ease;
}

.mobile-tab.active {
  background: var(--accent);
  color: #0b0d11;
  font-weight: 600;
}

/* 三栏主体 */
.workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  position: relative;
}

/* 左侧边栏 */
.sidebar {
  width: var(--sidebar-w);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border-right: 1px solid var(--border-subtle);
  transition: width 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
  overflow: hidden;
}

.sidebar.collapsed {
  width: 0;
  border-right-color: transparent;
  opacity: 0;
  pointer-events: none;
}

.sidebar-head {
  padding: 14px 14px 10px;
  display: flex;
  gap: 8px;
}

.btn-new-session {
  flex: 1;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--radius-sm);
  background: linear-gradient(135deg, var(--accent), color-mix(in srgb, var(--accent) 78%, #7a4b15));
  color: #0b0d11;
  font-weight: 600;
  font-size: 13px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  box-shadow: 0 6px 18px var(--accent-glow);
  transition: transform 140ms ease, filter 140ms ease;
}

.btn-new-session:hover:not(:disabled) {
  filter: brightness(1.06);
  transform: translateY(-1px);
}

.btn-new-session kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(11, 13, 17, 0.18);
  color: #0b0d11;
}

.sidebar-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 6px 10px 16px;
}

.sidebar-section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 8px 6px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-muted);
}

.nav-item {
  width: 100%;
  text-align: left;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  display: flex;
  flex-direction: column;
  gap: 3px;
  border: 1px solid transparent;
  transition: background 140ms ease, border-color 140ms ease;
  margin-bottom: 3px;
}

.nav-item:hover {
  background: var(--bg-hover);
}

.nav-item.active {
  background: var(--bg-active);
  border-color: var(--border-accent);
}

.nav-item-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.nav-item-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

/* 中间对话区 */
.chat-pane {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}

.config-banner {
  margin: 12px 24px 0;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
  background: var(--danger-soft);
  color: var(--text-primary);
  font-size: 13px;
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.chat-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 28px 28px 180px;
}

.chat-column {
  max-width: 780px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 22px;
}

/* 迎宾空态 */
.welcome-stage {
  margin: 40px auto 0;
  max-width: 680px;
  animation: fadeUp 420ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.welcome-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--accent);
  margin-bottom: 12px;
}

.welcome-title {
  font-family: var(--font-display);
  font-size: clamp(30px, 4vw, 42px);
  line-height: 1.15;
  font-weight: 400;
  margin: 0 0 12px;
  color: var(--text-primary);
}

.welcome-desc {
  margin: 0 0 24px;
  color: var(--text-secondary);
  font-size: 14.5px;
  max-width: 580px;
}

.spec-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 28px;
}

.spec-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-secondary);
}

.prompt-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.prompt-card {
  text-align: left;
  padding: 15px 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: transform 180ms ease, border-color 180ms ease, background 180ms ease;
}

.prompt-card:hover:not(:disabled) {
  transform: translateY(-2px);
  border-color: var(--border-accent);
  background: var(--bg-elevated);
}

.prompt-card-kicker {
  font-family: var(--font-mono);
  font-size: 10.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
}

.prompt-card-text {
  font-size: 13px;
  color: var(--text-primary);
  line-height: 1.48;
}

/* 问答轮次 */
.turn-block {
  display: flex;
  flex-direction: column;
  gap: 14px;
  animation: fadeUp 260ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.user-row {
  display: flex;
  justify-content: flex-end;
}

.user-bubble {
  max-width: 82%;
  padding: 12px 16px;
  border-radius: 16px 16px 4px 16px;
  background: var(--bg-user-bubble);
  border: 1px solid var(--border-accent);
  color: var(--text-primary);
  font-size: 14.5px;
  white-space: pre-wrap;
  word-break: break-word;
}

.assistant-card {
  border-radius: var(--radius-lg);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
  padding: 16px 20px;
  transition: border-color 160ms ease;
}

.assistant-card.selected-trace {
  border-color: var(--border-accent);
}

.assistant-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-subtle);
  flex-wrap: wrap;
}

.assistant-id {
  display: flex;
  align-items: center;
  gap: 8px;
}

.assistant-name {
  font-weight: 600;
  font-size: 13px;
  letter-spacing: 0.01em;
}

.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.badge-completed { background: var(--success-soft); color: var(--success); }
.badge-running   { background: var(--accent-soft);  color: var(--accent); }
.badge-stopped   { background: var(--warning-soft); color: var(--warning); }
.badge-error     { background: var(--danger-soft);  color: var(--danger); }
.badge-info      { background: var(--info-soft);    color: var(--info); }
.badge-neutral   { background: var(--bg-hover);     color: var(--text-secondary); }

.assistant-metrics {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.metric-chip {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.trace-jump-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 11px;
  transition: all 140ms ease;
}

.trace-jump-btn:hover {
  border-color: var(--border-accent);
  color: var(--accent);
}

/* 实时阶段 Loading 轨道 */
.live-rail {
  border-radius: var(--radius-md);
  border: 1px solid var(--border-accent);
  background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 8%, var(--bg-elevated)), var(--bg-surface));
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  position: relative;
  overflow: hidden;
}

.live-rail::before {
  content: "";
  position: absolute;
  inset: 0 0 auto 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--accent), var(--info), transparent);
  background-size: 200% 100%;
  animation: shimmerTrack 2.2s linear infinite;
}

.live-rail-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.live-stage-text {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--text-primary);
}

.live-controls {
  display: flex;
  align-items: center;
  gap: 10px;
}

.live-timer {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--accent-soft);
}

.btn-stop-inline {
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--danger) 55%, transparent);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: all 140ms ease;
}

.btn-stop-inline:hover:not(:disabled) {
  background: var(--danger);
  color: #ffffff;
}

.stage-stepper {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.stage-step {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  font-size: 11.5px;
  color: var(--text-muted);
  transition: all 180ms ease;
}

.stage-step.done {
  color: var(--success);
  border-color: color-mix(in srgb, var(--success) 32%, transparent);
}

.stage-step.current {
  color: var(--accent);
  border-color: var(--border-accent);
  background: var(--accent-soft);
  font-weight: 600;
}

.stage-pip {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

.stage-step.current .stage-pip {
  animation: pulseDot 1.2s ease-in-out infinite;
}

/* 安全 Markdown 正文样式 */
.markdown-body {
  color: var(--text-primary);
  font-size: 14.5px;
  line-height: 1.72;
  word-break: break-word;
}

.markdown-body > :first-child { margin-top: 0; }
.markdown-body > :last-child { margin-bottom: 0; }

.md-p { margin: 0 0 12px; }
.md-h { font-weight: 650; margin: 18px 0 10px; line-height: 1.35; color: var(--text-primary); }
.md-h1 { font-size: 18px; }
.md-h2 { font-size: 16px; }
.md-h3 { font-size: 14.5px; }
.md-h4 { font-size: 13.5px; color: var(--text-secondary); }

.md-list {
  margin: 0 0 12px;
  padding-left: 20px;
}
.md-list li {
  margin-bottom: 5px;
}

.md-quote {
  margin: 0 0 12px;
  padding: 8px 14px;
  border-left: 3px solid var(--accent);
  background: var(--bg-hover);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  color: var(--text-secondary);
}

.md-hr {
  border: none;
  border-top: 1px solid var(--border-subtle);
  margin: 16px 0;
}

.md-inline-code {
  font-family: var(--font-mono);
  font-size: 12.5px;
  padding: 1.5px 6px;
  border-radius: 5px;
  background: var(--bg-code);
  border: 1px solid var(--border-subtle);
  color: var(--accent);
}

.md-link {
  color: var(--info);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.md-code-block {
  margin: 12px 0;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-code);
  overflow: hidden;
}

.md-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.02);
}

.md-code-lang {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  text-transform: lowercase;
}

.md-copy-btn {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-secondary);
  padding: 2px 8px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  transition: all 120ms ease;
}

.md-copy-btn:hover {
  color: var(--text-primary);
  border-color: var(--border-accent);
}

.md-code-block pre {
  margin: 0;
  padding: 12px 14px;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.58;
}

.md-table-wrap {
  overflow-x: auto;
  margin: 12px 0;
}

.md-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.md-table th, .md-table td {
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  text-align: left;
}

.md-table th {
  background: var(--bg-hover);
  font-weight: 600;
}

/* 底部悬浮提问舱 */
.composer-dock {
  position: absolute;
  inset: auto 0 0 0;
  padding: 16px 28px 20px;
  background: linear-gradient(180deg, transparent, var(--bg-canvas) 36%);
  pointer-events: none;
}

.composer-shell {
  max-width: 780px;
  margin: 0 auto;
  border-radius: var(--radius-lg);
  background: var(--bg-glass);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  box-shadow: var(--shadow-composer);
  padding: 12px 14px 10px;
  pointer-events: auto;
  border: 1px solid var(--border-subtle);
  transition: border-color 160ms ease, box-shadow 160ms ease;
}

.composer-shell:focus-within {
  border-color: var(--border-accent);
}

.composer-input {
  width: 100%;
  min-height: 44px;
  max-height: 180px;
  resize: none;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 14.5px;
  line-height: 1.58;
  padding: 2px 4px;
}

.composer-input::placeholder {
  color: var(--text-muted);
}

.composer-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 8px;
  margin-top: 6px;
  border-top: 1px solid var(--border-subtle);
}

.composer-hints {
  display: flex;
  align-items: center;
  gap: 10px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  flex-wrap: wrap;
}

.btn-send {
  height: 34px;
  padding: 0 16px;
  border-radius: 999px;
  background: var(--accent);
  color: #0b0d11;
  font-weight: 650;
  font-size: 13px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  box-shadow: 0 6px 18px var(--accent-glow);
  transition: transform 120ms ease, filter 120ms ease;
}

.btn-send:hover:not(:disabled) {
  filter: brightness(1.08);
  transform: translateY(-1px);
}

.btn-send.stop-mode {
  background: var(--danger);
  color: #ffffff;
  box-shadow: 0 6px 18px rgba(239, 100, 97, 0.25);
}

/* 可拖拽分隔条 */
.resizer {
  width: 5px;
  cursor: col-resize;
  background: transparent;
  position: relative;
  z-index: 10;
  transition: background 140ms ease;
}

.resizer:hover, .resizer.dragging {
  background: var(--border-accent);
}

/* 右侧白盒轨迹检视器 */
.inspector {
  width: var(--inspector-w);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border-left: 1px solid var(--border-subtle);
  overflow: hidden;
}

.inspector.collapsed {
  width: 0 !important;
  border-left-color: transparent;
  pointer-events: none;
}

.inspector-head {
  padding: 13px 16px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.inspector-title-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.inspector-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.inspector-title {
  font-weight: 650;
  font-size: 13.5px;
  display: flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}

.inspector-subtitle {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.segmented {
  display: inline-flex;
  flex-shrink: 0;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  padding: 2px;
}

.segmented button {
  height: 24px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 11.5px;
  color: var(--text-secondary);
  white-space: nowrap;
  flex-shrink: 0;
  transition: all 140ms ease;
}

.segmented button.active {
  background: var(--bg-elevated);
  color: var(--text-primary);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.22);
}

.inspector-summary {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
  background: color-mix(in srgb, var(--bg-canvas) 45%, var(--bg-surface));
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.metric-box {
  padding: 8px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
}

.metric-label {
  font-family: var(--font-mono);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}

.metric-value {
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
  margin-top: 2px;
}

.incomplete-notice {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid color-mix(in srgb, var(--warning) 45%, transparent);
  background: var(--warning-soft);
  color: var(--warning);
  font-size: 12px;
}

.inspector-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
}

.inspector-empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--text-muted);
  padding: 28px;
  gap: 10px;
}

.inspector-empty-title {
  color: var(--text-secondary);
  font-weight: 600;
  font-size: 14px;
}

/* Round -> Request -> Record 时间线 */
.timeline {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-left: 18px;
}

.timeline::before {
  content: "";
  position: absolute;
  left: 6px;
  top: 10px;
  bottom: 10px;
  width: 1px;
  background: var(--border-strong);
}

.trace-node {
  position: relative;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  overflow: hidden;
  transition: border-color 140ms ease;
}

.trace-node:hover {
  border-color: var(--border-strong);
}

.trace-node::before {
  content: "";
  position: absolute;
  left: -15.5px;
  top: 15px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-muted);
  border: 2px solid var(--bg-surface);
}

.trace-node.kind-round_started::before { background: var(--accent); }
.trace-node.kind-model_request::before { background: var(--accent); }
.trace-node.kind-model_response::before { background: var(--success); }
.trace-node.kind-tool_result::before { background: var(--info); }
.trace-node.kind-round_finished::before { background: var(--success); }
.trace-node.kind-error::before { background: var(--danger); }

.trace-node-head {
  width: 100%;
  text-align: left;
  padding: 10px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.trace-node-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.trace-seq {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-muted);
  min-width: 24px;
  font-variant-numeric: tabular-nums;
}

.trace-kind {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  flex-shrink: 0;
}

.trace-brief {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.trace-node-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.trace-node-body {
  border-top: 1px solid var(--border-subtle);
  padding: 10px 12px 12px;
  background: var(--bg-code);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.trace-kv {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.json-viewer {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-secondary);
  overflow-x: auto;
  max-height: 360px;
  white-space: pre-wrap;
  word-break: break-word;
}

/* Toast 反馈 */
.toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  padding: 10px 14px;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-accent);
  color: var(--text-primary);
  font-size: 12.5px;
  box-shadow: var(--shadow-card);
  opacity: 0;
  transform: translateY(10px);
  pointer-events: none;
  transition: opacity 180ms ease, transform 180ms ease;
  z-index: 60;
}

.toast.show {
  opacity: 1;
  transform: translateY(0);
}

@keyframes pulseDot {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.82); }
}

@keyframes shimmerTrack {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

@keyframes fadeUp {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
}

/* 窄屏优雅适配：对话 / 轨迹视图切换 */
@media (max-width: 1080px) {
  .brand-tag, #thinking-badge, #toggle-inspector-btn {
    display: none !important;
  }
  .topbar {
    padding: 0 12px;
    gap: 8px;
  }
  .pill {
    max-width: 130px;
  }
  .prompt-grid {
    grid-template-columns: 1fr;
  }
  .stage-stepper {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .sidebar {
    position: absolute;
    inset: 0 auto 0 0;
    z-index: 30;
    box-shadow: var(--shadow-composer);
  }
  .resizer {
    display: none;
  }
  .mobile-tabs {
    display: inline-flex;
  }
  .workspace[data-mobile-view="chat"] .inspector {
    display: none;
  }
  .workspace[data-mobile-view="trace"] .chat-pane {
    display: none;
  }
  .workspace[data-mobile-view="trace"] .inspector {
    width: 100% !important;
    border-left: none;
  }
  .chat-scroll {
    padding: 20px 16px 180px;
  }
  .composer-dock {
    padding: 12px 14px 14px;
  }
}

/* 统一权限选择器与人工审批交互卡片 */
.permission-picker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 8px 0 10px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
  transition: border-color 0.16s ease, background 0.16s ease;
}
.permission-picker[data-level="ask"],
.permission-picker[data-level="auto-edit"] {
  border-color: rgba(232, 179, 90, 0.45);
}
.permission-picker[data-level="full-auto"] {
  border-color: var(--border-accent);
  background: var(--accent-soft);
}
.permission-picker-label {
  font-size: 11px;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}
.permission-select {
  appearance: none;
  background: transparent;
  border: none;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  outline: none;
  padding-right: 4px;
}
.permission-select:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
.pill-btn {
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease;
}
.pill-btn:hover {
  border-color: var(--border-accent);
  color: var(--accent);
}
.approval-card {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  border: 1px solid rgba(232, 179, 90, 0.5);
  background: linear-gradient(180deg, rgba(232, 179, 90, 0.11), rgba(232, 179, 90, 0.04));
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.approval-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.approval-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 13px;
  color: var(--warning);
}
.approval-summary {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-primary);
  word-break: break-all;
}
.approval-args {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-code);
  border: 1px solid var(--border-subtle);
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-secondary);
  max-height: 150px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
.approval-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.btn-approval {
  height: 30px;
  padding: 0 12px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 600;
  border: 1px solid var(--border-strong);
  transition: transform 0.12s ease, background 0.15s ease, border-color 0.15s ease;
}
.btn-approval:hover:not(:disabled) {
  transform: translateY(-1px);
}
.btn-approval-allow {
  background: var(--success-soft);
  border-color: rgba(62, 207, 156, 0.45);
  color: var(--success);
}
.btn-approval-session {
  background: var(--info-soft);
  border-color: rgba(93, 169, 233, 0.45);
  color: var(--info);
}
.btn-approval-deny {
  background: var(--danger-soft);
  border-color: rgba(239, 100, 97, 0.45);
  color: var(--danger);
}
.stream-caret {
  display: inline-block;
  width: 7px;
  height: 15px;
  margin-left: 3px;
  vertical-align: text-bottom;
  border-radius: 2px;
  background: var(--accent);
  animation: harnevo-caret-blink 0.9s steps(2, start) infinite;
}
@keyframes harnevo-caret-blink {
  to { visibility: hidden; }
}
.session-row {
  position: relative;
  display: flex;
  align-items: stretch;
  gap: 4px;
}
.session-row .nav-item {
  flex: 1;
  min-width: 0;
}
.session-del-btn {
  flex-shrink: 0;
  width: 24px;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  font-size: 13px;
  opacity: 0;
  transition: opacity 0.14s ease, color 0.14s ease, background 0.14s ease;
}
.session-row:hover .session-del-btn,
.session-del-btn:focus-visible {
  opacity: 1;
}
.session-del-btn:hover {
  color: var(--danger);
  background: var(--danger-soft);
}
.recovery-card {
  margin-top: 10px;
  padding: 11px 13px;
  border-radius: var(--radius-md);
  border: 1px solid rgba(232, 179, 90, 0.45);
  background: rgba(232, 179, 90, 0.08);
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12.5px;
}
.recovery-card.danger {
  border-color: rgba(239, 100, 97, 0.5);
  background: rgba(239, 100, 97, 0.09);
}
.recovery-effects {
  margin: 0;
  padding-left: 18px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-secondary);
}
.recovery-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.recovery-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-primary);
  cursor: pointer;
}

/* 项目切换器与弹窗 */
.project-switcher-btn {
  cursor: pointer;
  border-color: var(--border-accent);
  color: var(--text-primary);
  font-weight: 600;
  gap: 6px;
}
.project-switcher-btn:hover:not(:disabled) {
  background: var(--bg-surface-hover);
}
.project-switcher-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.project-modal {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.project-modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(4px);
}
.project-modal-card {
  position: relative;
  width: min(680px, 96vw);
  max-height: min(82vh, 720px);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px 20px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border-strong);
  background: var(--bg-elevated);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.project-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.project-modal-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}
.project-modal-sub {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-muted);
}
.project-add-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.project-path-input {
  flex: 1 1 240px;
  height: 34px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 12.5px;
  outline: none;
}
.project-path-input:focus {
  border-color: var(--accent);
}
.btn-project-primary {
  height: 34px;
  padding: 0 13px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--accent);
  background: var(--accent);
  color: #111;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.btn-project-primary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.project-browser {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.project-browser-bar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.project-browser-path {
  flex: 1;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.project-browser-list {
  max-height: 170px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.browser-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.browser-item:hover {
  background: var(--bg-surface-hover);
  border-color: var(--border-subtle);
}
.project-list-title {
  font-size: 11.5px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}
.project-list {
  flex: 1;
  min-height: 120px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.project-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
}
.project-item.active {
  border-color: var(--border-accent);
  background: var(--bg-surface-hover);
}
.project-item-main {
  min-width: 0;
  flex: 1;
}
.project-item-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.project-item-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.project-item-path {
  margin-top: 3px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.project-item-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
` + evalWorkbenchCss + memoryWorkbenchCss
