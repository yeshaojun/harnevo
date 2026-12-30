/**
 * Web 长期记忆白盒面板与轨迹召回卡片样式扩展（复用 Observatory 主题变量，兼容深色/浅色双主题）。
 */

export const memoryWorkbenchCss = `
/* 顶栏记忆模式选择器（与 permission-picker 同源精密仪器风格） */
.memory-picker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 8px 0 10px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
  flex-shrink: 0;
  transition: border-color 140ms ease, background 140ms ease;
}

.memory-picker[data-mode="auto"] {
  border-color: rgba(93, 169, 233, 0.36);
}

.memory-picker[data-mode="mind"] {
  border-color: var(--border-accent);
}

.memory-picker[data-mode="fast"] {
  border-color: rgba(62, 207, 156, 0.36);
}

.memory-picker[data-mode="off"] {
  opacity: 0.72;
}

.memory-picker-label {
  font-size: 11.5px;
  color: var(--text-muted);
  user-select: none;
}

.memory-select {
  background: transparent;
  border: none;
  outline: none;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 11.5px;
  cursor: pointer;
  padding-right: 2px;
}

.memory-select:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

/* 切换到「长期记忆」主视图时隐藏对话侧栏、聊天区与评测区，保留右侧白盒轨迹面板 */
.workspace[data-main-view="memory"] .sidebar,
.workspace[data-main-view="memory"] .chat-pane,
.workspace[data-main-view="memory"] .eval-pane {
  display: none !important;
}

.workspace[data-main-view="memory"] .memory-pane {
  display: flex !important;
}

.memory-pane {
  flex: 1;
  min-width: 0;
  display: flex;
  overflow: hidden;
  background: transparent;
}

.memory-sidebar {
  width: 276px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 14px;
  border-right: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  overflow-y: auto;
}

.memory-kpi-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.memory-kpi-card {
  padding: 10px 11px;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}

.memory-kpi-label {
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 3px;
}

.memory-kpi-value {
  font-family: var(--font-mono);
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.memory-kpi-sub {
  font-size: 11px;
  color: var(--text-secondary);
  margin-top: 2px;
}

.memory-filter-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.memory-filter-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

.memory-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.memory-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 140ms ease;
}

.memory-chip:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.memory-chip.active {
  background: var(--accent-soft);
  border-color: var(--border-accent);
  color: var(--accent);
}

.memory-search-input {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-size: 12.5px;
  outline: none;
}

.memory-search-input:focus {
  border-color: var(--border-accent);
}

.memory-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.memory-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  flex-wrap: wrap;
}

.memory-toolbar-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.memory-toolbar-heading {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.memory-toolbar-sub {
  font-size: 12px;
  color: var(--text-muted);
}

.memory-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.btn-memory-primary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-accent);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 140ms ease;
}

.btn-memory-primary:hover:not(:disabled) {
  background: var(--accent-glow);
}

.btn-memory-primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-memory-danger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(239, 100, 97, 0.32);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  cursor: pointer;
}

.btn-memory-danger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.memory-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 18px 20px 28px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.memory-recall-banner {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  border: 1px solid rgba(93, 169, 233, 0.28);
  background: linear-gradient(135deg, rgba(93, 169, 233, 0.09), rgba(224, 164, 88, 0.04));
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.memory-recall-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.memory-recall-thinking {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
}

.memory-slot-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.memory-slot-card {
  padding: 13px 15px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: border-color 140ms ease;
}

.memory-slot-card:hover {
  border-color: var(--border-strong);
}

.memory-slot-card.status-superseded,
.memory-slot-card.status-closed {
  opacity: 0.72;
}

.memory-slot-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.memory-slot-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.memory-slot-id {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--accent);
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--accent-soft);
}

.memory-slot-dim {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-primary);
  font-weight: 500;
}

.memory-scope-pill {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--info-soft);
  color: var(--info);
  border: 1px solid rgba(93, 169, 233, 0.25);
}

.memory-slot-content {
  font-size: 13.5px;
  color: var(--text-primary);
  line-height: 1.6;
}

.memory-slot-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--text-muted);
}

.memory-provenance-box {
  margin-top: 4px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-canvas);
  border: 1px dashed var(--border-strong);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.memory-episode-item {
  font-size: 12px;
  line-height: 1.55;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.memory-episode-item:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.memory-episode-meta {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 2px;
}

.memory-empty-card {
  padding: 36px 24px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border-strong);
  background: var(--bg-surface);
  text-align: center;
  color: var(--text-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

/* 右侧白盒轨迹检视器内的记忆召回摘要卡片 */
.inspector-memory-card {
  margin-top: 4px;
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(93, 169, 233, 0.28);
  background: rgba(93, 169, 233, 0.06);
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
}

.inspector-memory-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.inspector-memory-thinking {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.5;
  border-top: 1px solid var(--border-subtle);
  padding-top: 5px;
}

@media (max-width: 960px) {
  .memory-pane {
    flex-direction: column;
  }
  .memory-sidebar {
    width: 100%;
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
    max-height: 240px;
  }
}
`
