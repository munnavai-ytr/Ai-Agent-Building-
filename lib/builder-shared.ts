export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const OPENROUTER_MODEL = 'meta/muse-ember-1.1:free';

export type Framework = 'html' | 'react';
export type ViewState = 'home' | 'ide';
export type BuildStatus = 'idle' | 'building' | 'ready' | 'error';
export type StepStatus = 'pending' | 'active' | 'done' | 'error';
export type MobileTab = 'preview' | 'chat' | 'files';
export type CenterMode = 'preview' | 'code';

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface PlanStep {
  title: string;
  goal: string;
  files: string[];
}

export interface AppPlan {
  title: string;
  summary: string;
  designStyle?: string;
  features?: string[];
  steps: PlanStep[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'ai';
  text: string;
}

export type FailedAction =
  | { type: 'planner'; prompt: string; framework: Framework }
  | { type: 'buildStep'; stepIndex: number }
  | { type: 'followup'; userMessage: string };

export interface ProjectState {
  prompt: string;
  framework: Framework;
  title: string;
  files: GeneratedFile[];
  plan: AppPlan | null;
  stepStatuses: StepStatus[];
  messages: ChatMessage[];
  status: BuildStatus;
  phaseText: string;
  errorMessage: string | null;
  failedAction: FailedAction | null;
  previewKey: number;
  activeFile: string | null;
}

export interface ProjectHistoryRecord {
  id: string;
  title: string;
  framework: Framework;
  prompt: string;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
  pinnedAt?: number;
  project: ProjectState;
}

export interface BuilderResponse {
  explanation: string;
  files: GeneratedFile[];
}

export const PLANNER_SYSTEM_PROMPT = `You are a senior product planner for a no-code app builder. The user will describe an app idea. Plan it completely yourself: what the app is, its sections, features, data and interactions, and visual style. Return ONLY valid JSON, no markdown, no explanation outside the JSON. Schema: { title: string, summary: string (1-2 lines), designStyle: string (short), features: array of 3-5 short strings, steps: array of exactly 4 to 5 objects { title: string, goal: string (what this step builds), files: array of file paths } }. Steps must be in logical build order: 1) layout/structure, 2) UI components and styling, 3) core functionality and interactivity, 4) data/polish/responsive, 5) final polish if needed. Keep steps simple enough that each step's code fits in one response.`;

export const BUILDER_SYSTEM_PROMPT = `You are an expert front-end developer inside a no-code app builder. You receive the app idea, the full plan, the current step goal, and the current files. Build ONLY the current step's goal, but always return COMPLETE, full file contents (never partial patches or fragments), so the app runs after every step. Return ONLY valid JSON, no markdown, no explanation outside JSON. Schema: { explanation: string (one short friendly line about what you just built), files: array of { path: string, content: string } }. The app you generate must look modern and beautiful, be fully responsive, have realistic sample data, and every button/interaction must actually work with JavaScript. No lorem ipsum. No emojis in the generated app — use text or simple inline SVG/CSS shapes. No external CDNs except optionally Google Fonts.

FRAMEWORK FILE RULES:
- HTML mode: ALWAYS exactly one file, path "index.html", containing a complete standalone HTML document (DOCTYPE, head with style, body, inline script at the end). All CSS in a style tag, all JS in a script tag. No separate files, no CDN libraries except optional Google Fonts. Vanilla CSS + vanilla JS only.
- React mode: ALWAYS exactly these three complete files on every step: "index.html" (simple document with a title and div id root), "src/App.jsx", "src/index.css". In App.jsx: write plain JSX with NO import or export statements; access hooks via destructuring like const { useState, useEffect, useRef, useMemo } = React; define function App() and any helper components in the same file, using normal JSX and React.createElement-free syntax (the preview compiles JSX in browser). In index.css: normal CSS classes only, NO Tailwind directives, NO @apply. No external libraries. CRITICAL: Any import or export statement in App.jsx will crash the preview. Hooks come ONLY from the global React object via destructuring (const { useState } = React;). Before answering, double-check: zero import lines, zero export lines.`;

export function createEmptyProject(): ProjectState {
  return {
    prompt: '',
    framework: 'html',
    title: 'Untitled App',
    files: [],
    plan: null,
    stepStatuses: [],
    messages: [],
    status: 'idle',
    phaseText: '',
    errorMessage: null,
    failedAction: null,
    previewKey: 1,
    activeFile: null,
  };
}

export function makeId(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function normalizeProjectForHistory(p: ProjectState): ProjectState {
  if (p.status === 'building') {
    return {
      ...p,
      status: p.plan ? 'ready' : 'error',
      phaseText: p.plan ? 'Ready' : 'Error',
    };
  }
  return p;
}

export class ApiRequestError extends Error {
  isApiError = true;
  constructor(message: string) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export function normalizeFilePath(path: string, framework: Framework): string {
  const cleaned = path.trim().replace(/^\.\//, '').replace(/^\/+/, '');
  if (framework === 'html') {
    if (cleaned.endsWith('.html')) return 'index.html';
    return cleaned || 'index.html';
  }
  if (cleaned === 'App.jsx' || cleaned === 'src/App.js' || cleaned === 'App.js') {
    return 'src/App.jsx';
  }
  if (cleaned === 'index.css' || cleaned === 'App.css' || cleaned === 'src/App.css') {
    return 'src/index.css';
  }
  if (cleaned === 'public/index.html') {
    return 'index.html';
  }
  return cleaned;
}

export function mergeFiles(
  existing: GeneratedFile[],
  incoming: GeneratedFile[],
  framework: Framework
): { merged: GeneratedFile[]; changedPaths: string[] } {
  const map = new Map<string, string>();
  for (const f of existing) {
    map.set(f.path, f.content);
  }
  const changedPaths: string[] = [];
  for (const f of incoming) {
    const norm = normalizeFilePath(f.path, framework);
    if (map.get(norm) !== f.content) {
      changedPaths.push(norm);
    }
    map.set(norm, f.content);
  }
  const order = framework === 'react' ? ['index.html', 'src/App.jsx', 'src/index.css'] : ['index.html'];
  const merged: GeneratedFile[] = [];
  for (const p of order) {
    if (map.has(p)) {
      merged.push({ path: p, content: map.get(p)! });
      map.delete(p);
    }
  }
  for (const [path, content] of map.entries()) {
    merged.push({ path, content });
  }
  return { merged, changedPaths };
}

export function parseJSON<T>(content: string, validate: (data: unknown) => data is T): T {
  let text = content.trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('Response did not contain a JSON object.');
  }
  const jsonSlice = text.slice(firstBrace, lastBrace + 1);
  const parsed: unknown = JSON.parse(jsonSlice);
  if (!validate(parsed)) {
    throw new Error('JSON did not match the expected schema.');
  }
  return parsed;
}

export function isPlanValid(data: unknown): data is AppPlan {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;
  if (typeof obj.title !== 'string' || !obj.title.trim()) return false;
  if (typeof obj.summary !== 'string' || !obj.summary.trim()) return false;
  if (!Array.isArray(obj.steps) || obj.steps.length < 1) return false;
  for (const s of obj.steps) {
    if (!s || typeof s !== 'object') return false;
    const step = s as Record<string, unknown>;
    if (typeof step.title !== 'string' || typeof step.goal !== 'string') return false;
  }
  return true;
}

export function isBuilderResponseValid(data: unknown): data is BuilderResponse {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;
  if (typeof obj.explanation !== 'string') return false;
  if (!Array.isArray(obj.files) || obj.files.length < 1) return false;
  for (const f of obj.files) {
    if (!f || typeof f !== 'object') return false;
    const file = f as Record<string, unknown>;
    if (typeof file.path !== 'string' || typeof file.content !== 'string') return false;
  }
  return true;
}

export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return (
    !!signal?.aborted ||
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError')
  );
}
