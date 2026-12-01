export const STYLE_ELEMENT_ID = 'd0nj-narration-style'

const TEXT_FAMILY = 'var(--dsw-font-family, inherit)'
const CODE_FAMILY =
  'var(--dsw-font-markdown-code-block-font-family, var(--dsw-font-markdown-code-font-family, var(--dsw-font-family, ui-monospace)))'
const CODE = 'var(--dsw-font-markdown-code-block, var(--dsw-font-markdown-code))'
const LINE = 'var(--dsw-alias-border-l1)'
const DIM = 'var(--dsw-alias-label-secondary)'
const INK = 'var(--dsw-alias-label-primary)'
export const CARD_RADIUS = 'calc(var(--d0nj-radius-md, 8px) * 1.25)'
export const CARD_CLASS = 'd0nj-card'
export const CARD_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)'
const CARD_ENTER = `d0nj-card-enter 0.2s ${CARD_EASE} both`

export const CSS = `
.d0nj-narr {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 2px 0 6px;
  width: 100%;
  min-width: 0;
  border-radius: ${CARD_RADIUS};
  font-family: ${TEXT_FAMILY};
  color: ${INK};
  animation: ${CARD_ENTER};
}
.d0nj-narr-live {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  font-family: ${TEXT_FAMILY};
  font-size: var(--dsw-font-xxxs-11-font-size, 11px);
  color: ${DIM};
  text-align: left;
  cursor: pointer;
}
.d0nj-narr-live:focus-visible {
  outline: 2px solid ${INK};
  outline-offset: 2px;
}
.d0nj-narr-glyph {
  flex: none;
  width: 1em;
  height: 1em;
}
.d0nj-narr-elapsed {
  flex: none;
  font-variant-numeric: tabular-nums;
}
.d0nj-narr-sep {
  flex: none;
  opacity: 0.45;
}
.d0nj-narr-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: ${INK};
}
.d0nj-narr-rate {
  flex: none;
  font-family: ${CODE_FAMILY};
  font-variant-numeric: tabular-nums;
  color: ${DIM};
}
.d0nj-narr-live[data-working="true"] .d0nj-narr-label {
  animation: d0nj-shimmer 5s steps(48, end) infinite;
}
.d0nj-dots {
  flex: none;
  display: inline-flex;
  align-items: baseline;
  gap: 2px;
  height: 1em;
}
.d0nj-dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: currentColor;
  animation: d0nj-dot-wave 1.4s ease-in-out infinite;
}
.d0nj-dot:nth-child(2) { animation-delay: 0.18s; }
.d0nj-dot:nth-child(3) { animation-delay: 0.36s; }
.d0nj-word {
  display: inline-block;
  animation: d0nj-word-arrival 0.5s ease-out both;
}
.d0nj-narr-calls {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.d0nj-narr-call {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-family: ${TEXT_FAMILY};
  font-size: var(--dsw-font-xs-13-font-size, 13px);
}
.d0nj-narr-verb {
  flex: none;
  color: ${INK};
}
.d0nj-narr-arg {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: baseline;
  overflow: hidden;
  font-family: ${CODE_FAMILY};
  font-size: var(--dsw-font-xxs-12-font-size, 12px);
  color: ${DIM};
}
.d0nj-narr-dir {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  direction: rtl;
  text-align: left;
  opacity: 0.7;
}
.d0nj-narr-base {
  flex: none;
  white-space: pre;
  color: ${INK};
}
.d0nj-narr-caret {
  flex: none;
  width: 5px;
  height: 11px;
  margin-left: 2px;
  background: ${INK};
  transform-origin: 50% 60%;
  animation: d0nj-caret-pulse 1.1s var(--ease-basic, ease-in-out) infinite;
}
.d0nj-narr-call[data-preparing="false"] .d0nj-narr-caret { display: none; }
.d0nj-narr-spent {
  flex: none;
  font-family: ${CODE_FAMILY};
  font-size: var(--dsw-font-xxxs-11-font-size, 11px);
  font-variant-numeric: tabular-nums;
  color: ${DIM};
}
.d0nj-narr-think {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-left: 12px;
  border-left: 1px solid ${LINE};
}
.d0nj-narr-think-head {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: ${DIM};
  font-family: ${TEXT_FAMILY};
  font-size: var(--dsw-font-xxs-12-font-size, 12px);
  cursor: pointer;
}
.d0nj-narr-chevron {
  flex: none;
  width: 1em;
  height: 1em;
  transition: transform 0.2s ${CARD_EASE};
}
.d0nj-narr-think-head[aria-expanded="false"] .d0nj-narr-chevron { transform: rotate(-90deg); }
.d0nj-narr-think-head:hover { color: ${INK}; }
.d0nj-narr-think-head:focus-visible {
  outline: 2px solid ${INK};
  outline-offset: 2px;
}
.d0nj-narr-think-body {
  margin: 0;
  max-height: 40vh;
  overflow: auto;
}
.d0nj-narr-think-text {
  margin: 0;
  padding: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: ${TEXT_FAMILY};
  font-size: var(--dsw-font-xs-13-font-size, 13px);
  line-height: 1.7;
  color: ${DIM};
}
.d0nj-narr-answer {
  min-width: 0;
  max-height: 40vh;
  overflow: auto;
}
.d0nj-narr-plain {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: ${TEXT_FAMILY};
  font-size: var(--dsw-font-s-14-font-size, 14px);
  line-height: 1.65;
}
.d0nj-card {
  animation: ${CARD_ENTER};
}
.d0nj-tool {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  margin: 6px 0;
  border: 1px solid ${LINE};
  border-radius: ${CARD_RADIUS};
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
  contain: layout style;
  font-family: ${TEXT_FAMILY};
  color: ${INK};
  animation: ${CARD_ENTER};
}
.d0nj-tool > * + * { border-top: 1px solid ${LINE}; }
.d0nj-tool-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  padding: 7px 12px;
  font-size: var(--dsw-font-xs-13-font-size, 13px);
}
.d0nj-tool[data-state="start"] .d0nj-tool-head {
  position: relative;
}
.d0nj-tool[data-state="start"] .d0nj-tool-head::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, var(--dsw-alias-brand-primary), transparent);
  animation: d0nj-pending-sweep 1.8s ease-in-out infinite;
}
.d0nj-tool[data-state="start"] .d0nj-tool-state {
  animation: d0nj-state-pulse 1.8s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .d0nj-tool[data-state="start"] .d0nj-tool-head::after { animation: none; opacity: 0.35; }
  .d0nj-tool[data-state="start"] .d0nj-tool-state { animation: none; }
}
.d0nj-tool-icon {
  flex: none;
  align-self: center;
  display: block;
  width: 1em;
  height: 1em;
  color: ${DIM};
}
.d0nj-tool-icon[data-state="preparing"] { color: ${INK}; }
.d0nj-tool-icon[data-state="start"] { color: ${INK}; }
.d0nj-tool-icon[data-state="done"] { color: var(--dsw-alias-state-success-primary); }
.d0nj-tool-icon[data-state="failed"] { color: var(--dsw-alias-state-error-primary); }
.d0nj-spin-track { opacity: 0.18; }
.d0nj-spin-arc {
  transform-box: fill-box;
  transform-origin: center;
  animation: d0nj-spin 0.8s linear infinite;
}
.d0nj-beat-dot {
  transform-box: fill-box;
  transform-origin: center;
  animation: d0nj-beat 1.2s ease-in-out infinite;
}
.d0nj-tool-verb { flex: none; color: ${INK}; }
.d0nj-tool-target {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ${CODE_FAMILY};
  font-size: var(--dsw-font-xxs-12-font-size, 12px);
  color: ${DIM};
}
.d0nj-tool-state {
  flex: none;
  font-family: ${CODE_FAMILY};
  font-size: var(--dsw-font-xxxs-11-font-size, 11px);
  font-variant-numeric: tabular-nums;
  color: ${DIM};
}
.d0nj-tool[data-error="true"] .d0nj-tool-state { color: var(--dsw-alias-state-error-primary); }
.d0nj-tool-meta {
  padding: 6px 12px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-family: ${CODE_FAMILY};
  font-size: var(--dsw-font-xxs-12-font-size, 12px);
  color: ${DIM};
}
.d0nj-tool-args {
  margin: 0;
  padding: 8px 12px;
  overflow-x: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: ${CODE};
  color: ${DIM};
}
.d0nj-tool-command {
  margin: 0;
  padding: 8px 12px;
  overflow-x: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: ${CODE};
  color: ${INK};
}
.d0nj-tool-prompt {
  color: ${DIM};
  user-select: none;
}
.d0nj-tool-output {
  margin: 0;
  padding: 0;
  max-height: 60vh;
  overflow: auto;
  border-radius: ${CARD_RADIUS};
  font: ${CODE};
  line-height: 1.5;
  color: ${DIM};
}
.d0nj-tool-output-body {
  margin: 0;
  padding: 8px 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: ${CODE};
  line-height: 1.5;
}
.d0nj-tool-fold {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  visibility: hidden;
  transition:
    grid-template-rows 0.2s ${CARD_EASE},
    opacity 0.2s ${CARD_EASE},
    visibility 0.2s ${CARD_EASE};
}
.d0nj-tool-fold[data-expanded="true"] {
  grid-template-rows: 1fr;
  opacity: 1;
  visibility: visible;
}
.d0nj-tool-fold-body {
  margin: 0;
  padding: 8px 12px 0;
  min-height: 0;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: ${CODE};
  line-height: 1.5;
}
.d0nj-tool-fold + .d0nj-tool-output-body { padding: 0 12px 8px; }
.d0nj-tool[data-error="true"] .d0nj-tool-output { color: var(--dsw-alias-state-error-primary); }
.d0nj-term[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
.d0nj-term[data-tone="success"] { color: var(--dsw-alias-state-success-primary); }
.d0nj-term[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }
.d0nj-term[data-bold="true"] { font-weight: 600; }
.d0nj-term[data-dim="true"] { opacity: 0.65; }
.d0nj-term[data-underline="true"] { text-decoration: underline; }
.d0nj-tool-output:empty, .d0nj-tool-args:empty { display: none; }
.d0nj-tool-sub {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 12px;
}
.d0nj-tool-stat {
  flex: none;
  margin-left: 8px;
  font-family: ${CODE_FAMILY};
  font-size: var(--dsw-font-xxs-12-font-size, 12px);
  font-variant-numeric: tabular-nums;
  color: ${DIM};
}
.d0nj-diff {
  margin: 0;
  padding: 0;
  max-height: 60vh;
  overflow: auto;
  border-radius: ${CARD_RADIUS};
  font: ${CODE};
  line-height: 1.55;
}
.d0nj-diff-body {
  margin: 0;
  padding: 6px 0;
}
.d0nj-diff-line {
  display: flex;
  align-items: baseline;
  padding: 0 10px;
  white-space: pre;
  color: ${INK};
}
.d0nj-code[data-tone="keyword"] { color: var(--dsw-alias-brand-primary); }
.d0nj-code[data-tone="call"] { color: var(--dsw-alias-state-warn-primary); }
.d0nj-code[data-tone="string"] { color: var(--dsw-alias-state-success-primary); }
.d0nj-code[data-tone="number"] { color: var(--dsw-alias-state-idle-primary); }
.d0nj-code[data-tone="comment"] {
  color: var(--dsw-alias-label-secondary);
  font-style: italic;
}
.d0nj-diff-line[data-kind="hunk"] {
  display: block;
  padding: 2px 10px;
  color: ${DIM};
  opacity: 0.75;
}
.d0nj-diff-line[data-kind="add"] {
  color: var(--dsw-alias-state-success-primary);
  background: color-mix(in oklab, var(--dsw-alias-state-success-primary) 14%, transparent);
}
.d0nj-diff-line[data-kind="remove"] {
  color: var(--dsw-alias-state-error-primary);
  background: color-mix(in oklab, var(--dsw-alias-state-error-primary) 14%, transparent);
}
.d0nj-diff-sign {
  flex: none;
  width: 1ch;
}
.d0nj-diff-no {
  flex: none;
  padding: 0 6px 0 2px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  opacity: 0.5;
}
.d0nj-diff-bar {
  flex: none;
  margin-right: 8px;
  opacity: 0.25;
}
.d0nj-diff-text {
  flex: 1 1 auto;
  white-space: pre;
}
.d0nj-tool-out-wrap {
  display: flex;
  flex-direction: column;
}
.d0nj-tool-more {
  align-self: flex-start;
  margin: 8px 12px 0;
  padding: 0;
  border: 0;
  background: transparent;
  font-family: ${CODE_FAMILY};
  font-size: var(--dsw-font-xxxs-11-font-size, 11px);
  color: ${DIM};
  cursor: pointer;
}
.d0nj-tool-more:hover { color: ${INK}; }
.d0nj-tool-more:focus-visible {
  outline: 2px solid ${INK};
  outline-offset: 2px;
}
.d0nj-ctx {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  border: 1px solid ${LINE};
  border-radius: ${CARD_RADIUS};
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
  contain: layout style;
  font-family: ${TEXT_FAMILY};
  color: ${INK};
  animation: ${CARD_ENTER};
}
.d0nj-ctx-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 7px 12px;
  border: 0;
  background: transparent;
  color: ${INK};
  font-family: ${TEXT_FAMILY};
  font-size: var(--dsw-font-xs-13-font-size, 13px);
  text-align: left;
  cursor: pointer;
}
.d0nj-ctx-head:hover { background: var(--dsw-alias-bg-layer-2); }
.d0nj-ctx-head:focus-visible {
  outline: 2px solid ${INK};
  outline-offset: -2px;
}
.d0nj-ctx-glyph {
  flex: none;
  display: block;
  color: var(--dsw-alias-brand-primary);
}
.d0nj-ctx[data-role="recall"] .d0nj-ctx-glyph { color: var(--dsw-alias-label-secondary); }
.d0nj-ctx-title { flex: none; color: ${DIM}; }
.d0nj-ctx-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ${CODE_FAMILY};
  font-size: var(--dsw-font-xxs-12-font-size, 12px);
}
.d0nj-ctx-form,
.d0nj-ctx-meta {
  flex: none;
  font-family: ${CODE_FAMILY};
  font-variant-numeric: tabular-nums;
  font-size: var(--dsw-font-xxxs-11-font-size, 11px);
  color: ${DIM};
}
.d0nj-ctx-chevron {
  flex: none;
  width: 1em;
  height: 1em;
  color: ${DIM};
  transition: transform 0.2s ${CARD_EASE};
}
.d0nj-ctx-head[aria-expanded="false"] .d0nj-ctx-chevron { transform: rotate(-90deg); }
.d0nj-ctx-body {
  margin: 0;
  padding: 8px 12px;
  max-height: 40vh;
  overflow: auto;
  border-top: 1px solid ${LINE};
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: ${CODE_FAMILY};
  font-size: var(--dsw-font-xs-13-font-size, 13px);
  line-height: 1.55;
  color: ${DIM};
}
.d0nj-ctx-more {
  padding: 0 12px 7px;
  font-family: ${CODE_FAMILY};
  font-size: var(--dsw-font-xxxs-11-font-size, 11px);
  color: ${DIM};
}
@keyframes d0nj-pending-sweep {
  from { transform: translateX(-100%); }
  to { transform: translateX(100%); }
}
@keyframes d0nj-state-pulse {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}
@keyframes d0nj-spin {
  to { transform: rotate(360deg); }
}
@keyframes d0nj-beat {
  0%, 100% { opacity: 0.4; transform: scale(0.7); }
  50% { opacity: 1; transform: scale(1); }
}
@keyframes d0nj-caret-pulse {
  0%, 100% { transform: scale(1); }
  20% { transform: scale(0.92); }
  50% { transform: scale(1.22); }
  75% { transform: scale(0.96); }
}
@keyframes d0nj-word-arrival {
  0% { opacity: 0; transform: translateY(1px); filter: blur(2px); }
  100% { opacity: 1; transform: translateY(0); filter: blur(0); }
}
@keyframes d0nj-shimmer {
  0%, 100% { color: ${INK}; }
  50% { color: ${DIM}; }
}
@keyframes d0nj-dot-wave {
  0%, 10%, 100% { opacity: 0.28; transform: translateY(0); }
  25% { animation-timing-function: steps(6, end); transform: translateY(1.2px); }
  55% { opacity: 0.95; transform: translateY(-2px); }
  70% { transform: translateY(0); }
}
@keyframes d0nj-card-enter {
  0% { opacity: 0; transform: translateY(2px); }
  100% { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .d0nj-narr-caret, .d0nj-spin-arc, .d0nj-beat-dot { animation: none; }
  .d0nj-narr-chevron, .d0nj-ctx-chevron, .d0nj-tool-fold { transition: none; }
  .d0nj-beat-dot { opacity: 1; transform: none; }
  .d0nj-narr, .d0nj-card, .d0nj-word, .d0nj-dot, .d0nj-narr-live[data-working="true"] .d0nj-narr-label, .d0nj-tool, .d0nj-ctx { animation: none; }
}
`

export const PHASE_COLOUR: Readonly<Record<string, string>> = {
  idle: 'var(--dsw-alias-state-idle-primary)',
  thinking: 'var(--dsw-alias-label-secondary)',
  writing: 'var(--dsw-alias-label-primary)',
  calling: 'var(--dsw-alias-label-primary)',
  holding: 'var(--dsw-alias-state-warn-primary)',
}
