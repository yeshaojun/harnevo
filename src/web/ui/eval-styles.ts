/**
 * Web 评测中心样式扩展（复用 Observatory 主题变量，自动兼容深色/浅色双主题）。
 */

export const evalWorkbenchCss = `
/* 顶部主功能导航菜单（对话与轨迹 | 评测中心） */
.primary-nav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.primary-nav .nav-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  border-radius: 7px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-secondary);
  transition: background 140ms ease, color 140ms ease;
}

.primary-nav .nav-tab:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.primary-nav .nav-tab.active {
  background: var(--accent-soft);
  color: var(--accent);
  box-shadow: 0 0 0 1px var(--border-accent) inset;
}

.primary-nav .nav-count {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 0 6px;
  height: 17px;
  line-height: 17px;
  border-radius: 999px;
  background: var(--bg-canvas);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.primary-nav .nav-tab.active .nav-count {
  color: var(--accent);
  border-color: var(--border-accent);
}

/* 切换到评测中心视图时隐藏对话侧栏与聊天区，保留右侧白盒轨迹面板用于 Trial 一键回放 */
.workspace[data-main-view="eval"] .sidebar,
.workspace[data-main-view="eval"] .chat-pane {
  display: none;
}

.workspace[data-main-view="eval"] .eval-pane {
  display: flex !important;
}

.eval-pane {
  flex: 1;
  min-width: 0;
  display: flex;
  overflow: hidden;
  background: transparent;
}

/* 左侧历史评测列表栏 */
.eval-sidebar {
  width: 288px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  overflow: hidden;
}

.eval-sidebar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 14px 12px;
  border-bottom: 1px solid var(--border-subtle);
}

.eval-sidebar-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.eval-sidebar-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.eval-run-card {
  width: 100%;
  text-align: left;
  padding: 11px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  transition: border-color 140ms ease, background 140ms ease, transform 120ms ease;
  cursor: pointer;
}

.eval-run-card:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.eval-run-card.active {
  border-color: var(--border-accent);
  background: var(--bg-active);
}

.eval-run-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.eval-run-label {
  font-weight: 600;
  font-size: 13.5px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.eval-run-score {
  font-family: var(--font-mono);
  font-size: 12.5px;
  font-weight: 700;
  color: var(--accent);
  flex-shrink: 0;
}

.eval-run-meta {
  margin-top: 5px;
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 11px;
  color: var(--text-muted);
  font-family: var(--font-mono);
}

.eval-mini-bar {
  margin-top: 8px;
  height: 5px;
  border-radius: 999px;
  background: var(--bg-canvas);
  overflow: hidden;
}

.eval-mini-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--success));
  transition: width 260ms ease;
}

.eval-run-card-actions {
  margin-top: 8px;
  display: flex;
  gap: 6px;
}

.eval-pin-btn {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  background: var(--bg-canvas);
  transition: all 120ms ease;
}

.eval-pin-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.eval-pin-btn.pinned-base {
  border-color: var(--info);
  color: var(--info);
  background: var(--info-soft);
}

.eval-pin-btn.pinned-cand {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

/* 右侧评测主区域 */
.eval-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.eval-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 22px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  flex-wrap: wrap;
}

.eval-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 48px;
}

.eval-container {
  max-width: 1060px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.eval-hero {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.eval-hero-title {
  font-family: var(--font-display);
  font-size: 26px;
  line-height: 1.2;
  margin: 0;
  color: var(--text-primary);
}

.eval-hero-sub {
  margin-top: 6px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
  font-family: var(--font-mono);
}

/* KPI 卡片网格 */
.eval-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 12px;
}

.eval-kpi-card {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-card);
}

.eval-kpi-label {
  font-size: 11.5px;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}

.eval-kpi-value {
  margin-top: 6px;
  font-family: var(--font-mono);
  font-size: 22px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.15;
}

.eval-kpi-sub {
  margin-top: 5px;
  font-size: 11.5px;
  color: var(--text-secondary);
  font-family: var(--font-mono);
}

.eval-delta-pos { color: var(--success); font-weight: 600; }
.eval-delta-neg { color: var(--danger); font-weight: 600; }
.eval-delta-flat { color: var(--text-muted); }

/* 筛选条与状态徽章 */
.eval-filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.eval-chip-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.eval-chip {
  height: 27px;
  padding: 0 11px;
  border-radius: 999px;
  font-size: 12px;
  color: var(--text-secondary);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  transition: all 120ms ease;
}

.eval-chip:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.eval-chip.active {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: var(--border-accent);
}

.eval-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-family: var(--font-mono);
  font-weight: 600;
  border: 1px solid transparent;
}

.eval-badge-pass, .eval-badge-improved {
  color: var(--success);
  background: var(--success-soft);
  border-color: rgba(62, 207, 156, 0.28);
}

.eval-badge-fail, .eval-badge-regressed {
  color: var(--danger);
  background: var(--danger-soft);
  border-color: rgba(239, 100, 97, 0.28);
}

.eval-badge-warn, .eval-badge-version_changed {
  color: var(--warning);
  background: var(--warning-soft);
  border-color: rgba(232, 179, 90, 0.34);
}

.eval-badge-info, .eval-badge-added {
  color: var(--info);
  background: var(--info-soft);
  border-color: rgba(93, 169, 233, 0.28);
}

.eval-badge-muted, .eval-badge-unchanged, .eval-badge-removed {
  color: var(--text-secondary);
  background: var(--bg-canvas);
  border-color: var(--border-subtle);
}

/* 任务手风琴卡片 */
.eval-task-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.eval-task-card {
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  overflow: hidden;
}

.eval-task-head {
  width: 100%;
  text-align: left;
  padding: 13px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  cursor: pointer;
}

.eval-task-head:hover {
  background: var(--bg-hover);
}

.eval-task-main {
  min-width: 0;
  flex: 1;
}

.eval-task-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.eval-task-id {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--accent);
}

.eval-task-title {
  font-weight: 600;
  color: var(--text-primary);
}

.eval-task-tags {
  margin-top: 6px;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
  font-family: var(--font-mono);
}

.eval-task-stats {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 12px;
}

.eval-score-bar-wrap {
  width: 96px;
}

.eval-task-body {
  border-top: 1px solid var(--border-subtle);
  padding: 14px 16px;
  background: var(--bg-surface);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.eval-trial-box {
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
}

.eval-trial-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.eval-trace-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 7px;
  font-size: 12px;
  color: var(--accent);
  background: var(--accent-soft);
  border: 1px solid var(--border-accent);
  transition: opacity 120ms ease;
}

.eval-trace-btn:hover {
  opacity: 0.88;
}

.eval-grader-list {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.eval-grader-row {
  padding: 8px 10px;
  border-radius: 7px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
}

.eval-grader-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.eval-assertion-list {
  margin-top: 6px;
  padding-left: 12px;
  border-left: 2px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

/* 双版本对比面板 */
.eval-compare-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}

.eval-select-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 210px;
}

.eval-select-label {
  font-size: 11px;
  color: var(--text-muted);
  font-family: var(--font-mono);
}

.eval-select {
  height: 34px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 12.5px;
}

.eval-compare-table-wrap {
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  overflow-x: auto;
}

.eval-compare-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.eval-compare-table th {
  text-align: left;
  padding: 10px 12px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  white-space: nowrap;
}

.eval-compare-table td {
  padding: 11px 12px;
  border-bottom: 1px solid var(--border-subtle);
  vertical-align: middle;
}

.eval-compare-table tr:last-child td {
  border-bottom: none;
}

.eval-dual-bars {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 120px;
}

.eval-dual-bar-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-muted);
}

.eval-dual-bar-track {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: var(--bg-canvas);
  overflow: hidden;
}

.eval-dual-bar-a {
  height: 100%;
  background: var(--info);
  border-radius: 999px;
}

.eval-dual-bar-b {
  height: 100%;
  background: var(--accent);
  border-radius: 999px;
}

.eval-empty-card {
  padding: 36px 28px;
  border-radius: var(--radius-lg);
  border: 1px dashed var(--border-strong);
  background: var(--bg-elevated);
  text-align: center;
  max-width: 620px;
  margin: 40px auto;
}

.eval-empty-card h2 {
  margin: 0 0 8px;
  font-family: var(--font-display);
  font-size: 24px;
}

.eval-empty-card pre {
  margin: 14px auto 0;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  background: var(--bg-code);
  border: 1px solid var(--border-subtle);
  text-align: left;
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-x: auto;
}

@media (max-width: 1080px) {
  .eval-pane {
    flex-direction: column;
  }
  .eval-sidebar {
    width: 100%;
    max-height: 210px;
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
  }
}
`
