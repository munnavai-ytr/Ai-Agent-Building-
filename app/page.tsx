'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiRequestError,
  AppPlan,
  BUILDER_SYSTEM_PROMPT,
  BuilderResponse,
  CenterMode,
  ChatMessage,
  createEmptyProject,
  FailedAction,
  Framework,
  GeneratedFile,
  isAbortError,
  isBuilderResponseValid,
  isPlanValid,
  makeId,
  mergeFiles,
  MobileTab,
  normalizeProjectForHistory,
  OPENROUTER_MODEL,
  OPENROUTER_URL,
  parseJSON,
  PLANNER_SYSTEM_PROMPT,
  PlanStep,
  ProjectHistoryRecord,
  ProjectState,
  StepStatus,
  ViewState,
} from '@/lib/builder-shared';

const STORAGE_KEY_API = 'appbuilder_openrouter_key';
const STORAGE_KEY_PROJECT = 'appbuilder_project_v1';

interface PersistedData {
  currentView: ViewState;
  project: ProjectState;
  historyId: string | null;
}

const HISTORY_DB_NAME = 'ai-app-builder-db';
const HISTORY_DB_VERSION = 1;
const HISTORY_STORE = 'projects';

function openHistoryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(HISTORY_DB_NAME, HISTORY_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(HISTORY_STORE)) {
        const store = db.createObjectStore(HISTORY_STORE, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbRequestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGetAllProjects(): Promise<ProjectHistoryRecord[]> {
  const db = await openHistoryDb();
  try {
    const tx = db.transaction(HISTORY_STORE, 'readonly');
    const all = (await idbRequestToPromise(
      tx.objectStore(HISTORY_STORE).getAll() as IDBRequest<ProjectHistoryRecord[]>
    )) as ProjectHistoryRecord[];
    return (all || []).sort((a, b) => {
      const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      if (a.pinned && b.pinned) {
        const pinnedAtDiff = (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
        if (pinnedAtDiff !== 0) return pinnedAtDiff;
      }
      return b.updatedAt - a.updatedAt;
    });
  } finally {
    db.close();
  }
}

async function idbGetProject(id: string): Promise<ProjectHistoryRecord | undefined> {
  const db = await openHistoryDb();
  try {
    const tx = db.transaction(HISTORY_STORE, 'readonly');
    return (await idbRequestToPromise(
      tx.objectStore(HISTORY_STORE).get(id) as IDBRequest<ProjectHistoryRecord | undefined>
    )) as ProjectHistoryRecord | undefined;
  } finally {
    db.close();
  }
}

async function idbPutProject(record: ProjectHistoryRecord): Promise<void> {
  const db = await openHistoryDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE, 'readwrite');
      tx.objectStore(HISTORY_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function idbDeleteProject(id: string): Promise<void> {
  const db = await openHistoryDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE, 'readwrite');
      tx.objectStore(HISTORY_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}



/* ---------------- Inline SVG Icons ---------------- */

function SparklesIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
      <path d="M19 3v3" />
      <path d="M20.5 4.5h-3" />
      <path d="M5 17v3" />
      <path d="M6.5 18.5h-3" />
    </svg>
  );
}

function ArrowUpIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 19V5" />
      <path d="M5 12l7-7 7 7" />
    </svg>
  );
}

function ArrowLeftIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 12H5" />
      <path d="M12 19l-7-7 7-7" />
    </svg>
  );
}

function RefreshIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function FileIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
    </svg>
  );
}

function EyeIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function CodeIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 18l6-6-6-6" />
      <path d="M8 6l-6 6 6 6" />
    </svg>
  );
}

function CheckIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

function KeyIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="M21 2l-9.6 9.6" />
      <path d="M15.5 7.5l3 3L22 7l-3-3" />
    </svg>
  );
}

function HistoryIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 2.6-6.4" />
      <path d="M3 4v5h5" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function TrashIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M6 6l1 14h10l1-14" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}

function StopIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2.5" />
    </svg>
  );
}

function DotsVerticalIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="5" r="1.75" />
      <circle cx="12" cy="12" r="1.75" />
      <circle cx="12" cy="19" r="1.75" />
    </svg>
  );
}

function PinIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

/* ---------------- Helpers ---------------- */

function formatRelativeTime(ts: number): string {
  const diff = new Date().getTime() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

function getFileColorClass(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.html')) return 'text-orange-400';
  if (lower.endsWith('.jsx') || lower.endsWith('.js') || lower.endsWith('.tsx')) return 'text-blue-400';
  if (lower.endsWith('.css')) return 'text-violet-400';
  return 'text-[#9C9CA8]';
}

async function callServerProxy(
  apiKey: string,
  systemPrompt: string,
  userContent: string,
  temperature: number,
  signal?: AbortSignal
): Promise<string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers['x-openrouter-key'] = apiKey;
  }

  let response: Response;
  try {
    response = await fetch('/api/build', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mode: 'proxy',
        systemPrompt,
        userContent,
        temperature,
      }),
      signal,
    });
  } catch (err) {
    if (isAbortError(err, signal)) {
      throw err;
    }
    throw new ApiRequestError(
      'Network error while connecting to the build server. Check your connection and press Retry.'
    );
  }

  let data: Record<string, unknown>;
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch (err) {
    if (isAbortError(err, signal)) {
      throw err;
    }
    throw new ApiRequestError(
      `Build server returned an unexpected response (HTTP ${response.status}). Press Retry to try again.`
    );
  }

  if (!response.ok) {
    const msg =
      typeof data.error === 'string' && data.error
        ? data.error
        : `Build request failed (HTTP ${response.status}). Press Retry to try again.`;
    throw new ApiRequestError(msg);
  }

  const content = data.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ApiRequestError('The AI returned an empty response. Press Retry to try again.');
  }
  return content;
}

async function callOpenRouter(
  apiKey: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  temperature: number,
  signal?: AbortSignal
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : '',
        'X-Title': 'AI App Builder',
      },
      body: JSON.stringify({
        model: OPENROUTER_MODEL,
        messages,
        temperature,
        stream: false,
      }),
      signal,
    });
  } catch (err) {
    if (isAbortError(err, signal)) {
      throw err;
    }
    throw new ApiRequestError('Network error while connecting to OpenRouter. Check your connection and press Retry.');
  }

  if (response.status === 401) {
    throw new ApiRequestError('Your OpenRouter API key looks invalid. Check the key on the Home page.');
  }
  if (response.status === 429) {
    throw new ApiRequestError('The free model is busy or rate-limited right now. Wait a few seconds and press Retry.');
  }

  let data: Record<string, unknown>;
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch (err) {
    if (isAbortError(err, signal)) {
      throw err;
    }
    throw new ApiRequestError(`OpenRouter returned an unexpected response (HTTP ${response.status}). Press Retry to try again.`);
  }

  if (data && typeof data.error === 'object' && data.error !== null) {
    const errObj = data.error as Record<string, unknown>;
    const code = errObj.code;
    const msg = typeof errObj.message === 'string' ? errObj.message : 'OpenRouter API error.';
    if (code === 401 || /unauthorized|invalid.*key|auth/i.test(msg)) {
      throw new ApiRequestError('Your OpenRouter API key looks invalid. Check the key on the Home page.');
    }
    if (code === 429 || /rate.?limit|busy|too many requests|quota/i.test(msg)) {
      throw new ApiRequestError('The free model is busy or rate-limited right now. Wait a few seconds and press Retry.');
    }
    throw new ApiRequestError(msg);
  }

  if (!response.ok) {
    throw new ApiRequestError(`OpenRouter request failed (HTTP ${response.status}). Press Retry to try again.`);
  }

  const choices = data.choices as Array<{ message?: { content?: string } }> | undefined;
  const content = choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ApiRequestError('The AI returned an empty response. Press Retry to try again.');
  }
  return content;
}

async function callAI(
  apiKey: string,
  systemPrompt: string,
  userContent: string,
  temperature: number,
  signal?: AbortSignal,
  preferServerProxy = true
): Promise<string> {
  if (preferServerProxy) {
    return callServerProxy(apiKey, systemPrompt, userContent, temperature, signal);
  }
  return callOpenRouter(
    apiKey,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    temperature,
    signal
  );
}

async function callAIJson<T>(
  apiKey: string,
  systemPrompt: string,
  userContent: string,
  temperature: number,
  validate: (data: unknown) => data is T,
  signal?: AbortSignal,
  preferServerProxy = true
): Promise<T> {
  const firstRaw = await callAI(
    apiKey,
    systemPrompt,
    userContent,
    temperature,
    signal,
    preferServerProxy
  );
  try {
    return parseJSON(firstRaw, validate);
  } catch (err) {
    if (isAbortError(err, signal)) {
      throw err;
    }
    const retryPrompt = `${userContent}\n\nYour previous output was not valid JSON:\n${firstRaw.slice(0, 600)}\n\nReturn ONLY valid JSON, no markdown, no explanation.`;
    const retryRaw = preferServerProxy
      ? await callServerProxy(apiKey, systemPrompt, retryPrompt, temperature, signal)
      : await callOpenRouter(
          apiKey,
          [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
            { role: 'assistant', content: firstRaw },
            {
              role: 'user',
              content:
                'Your previous output was not valid JSON. Return ONLY valid JSON, no markdown, no explanation.',
            },
          ],
          temperature,
          signal
        );
    try {
      return parseJSON(retryRaw, validate);
    } catch (retryErr) {
      if (isAbortError(retryErr, signal)) {
        throw retryErr;
      }
      throw new Error('The AI returned malformed output twice. Press Retry to try this step again.');
    }
  }
}

function sanitizeReactJsx(rawCode: string): string {
  let code = rawCode;

  // 0) Leading markdown fence on same line as first code: ```jsx import ...
  code = code.replace(/^\s*```[a-zA-Z]*[ \t]*/, '');
  // 1) Fence-only lines anywhere (opened/closed code fences)
  code = code.replace(/^\s*```[a-zA-Z]*\s*$/gm, '');
  // 2) If a block comment shares the import's line, push the import to its own line start
  code = code.replace(/^([ \t]*\/\*[\s\S]*?\*\/[ \t]*)(?=import\s)/gm, '$1\n');

  const importFrom = /(^|[;\n])(\s*import\s+[\s\S]*?\s*\bfrom\s*['"][^'"]+['"]\s*;?)/gm;
  const importSideEffect = /(^|[;\n])(\s*import\s+['"][^'"]+['"]\s*;?)/gm;
  const exportDefaultIdentifier = /(^|[;\n])(\s*export\s+default\s+[A-Za-z0-9_$]+\s*;?)/gm;

  function untilStable(re: RegExp, replacement: string) {
    let previous = '';
    let guard = 0;
    do {
      previous = code;
      code = code.replace(re, replacement);
      guard += 1;
    } while (code !== previous && guard < 6);
  }

  // 3) Remove import statements wherever they start (line start or after ';'),
  //    including trailing comments and code later on the same line.
  untilStable(importFrom, '$1');
  untilStable(importSideEffect, '$1');

  // 4) Keep the declaration when the model writes export default function/class App
  code = code.replace(/\bexport\s+default\s+function\s+/g, 'function ');
  code = code.replace(/\bexport\s+default\s+class\s+/g, 'class ');

  // 5) Remove bare `export default App;` statements
  untilStable(exportDefaultIdentifier, '$1');

  // 6) Strip remaining export keywords on declarations
  code = code.replace(/\bexport\s+(?=const|let|var|function|class)\b/g, '');

  // 7) Prevent premature closing of the preview script tag
  code = code.replace(/<\/script>/gi, '<\\/script>');

  // 8) Last-resort sweep: drop any leftover whole line that is an import statement.
  //    Dynamic import() expressions are kept.
  code = code
    .split('\n')
    .filter((line) => {
      if (/^\s*import\s*\(/.test(line)) return true;
      return !/^\s*import\s+(?:[\s\S]*?\bfrom\s*['"]|['"])/.test(line);
    })
    .join('\n');

  return code;
}

function buildReactPreviewHtml(files: GeneratedFile[], title: string): string {
  const indexHtml = files.find((f) => f.path === 'index.html')?.content ?? '';
  const appJsx = files.find((f) => f.path === 'src/App.jsx')?.content ?? '';
  const indexCss = files.find((f) => f.path === 'src/index.css')?.content ?? '';

  if (!appJsx.trim()) return '';

  // Extract any Google Font links from generated index.html if present
  const fontLinks = (indexHtml.match(/<link[^>]+fonts\.googleapis\.com[^>]*>/gi) || []).join('\n  ');
  const safeCss = indexCss.replace(/<\/style>/gi, '<\\/style>');
  const safeJsx = sanitizeReactJsx(appJsx);

  // If the AI used imported React hook names (e.g. useState) without the
  // global destructure line, inject ONE guarded destructure for missing names.
  const importedNames = new Set<string>();
  const importRe = /^\s*import\s+([\s\S]*?)\s*\bfrom\s*['"]react['"]/gm;
  let m: RegExpExecArray | null;
  while ((m = importRe.exec(appJsx)) !== null) {
    const clause = m[1];
    const brace = clause.match(/\{([\s\S]*?)\}/);
    if (brace) {
      for (const part of brace[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) importedNames.add(name);
      }
    }
  }
  const declaredNames = new Set<string>();
  const destructureRe = /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*React\b/g;
  let d: RegExpExecArray | null;
  while ((d = destructureRe.exec(safeJsx)) !== null) {
    for (const part of d[1].split(',')) {
      const name = part.trim().split(':').pop()?.trim().split('=')[0].trim();
      if (name) declaredNames.add(name);
    }
  }
  const missingNames = [...importedNames].filter((n) => !declaredNames.has(n));
  const safeJsxWithHooks =
    missingNames.length > 0
      ? `const { ${missingNames.join(', ')} } = React;\n${safeJsx}`
      : safeJsx;

  const safeTitle = (title || 'Preview').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  ${fontLinks}
  <style>
    ${safeCss}
    #__preview_error_bar {
      display: none;
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      z-index: 999999;
      background: #991b1b;
      color: #fef2f2;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      line-height: 1.5;
      padding: 10px 14px;
      border-bottom: 1px solid #f87171;
      white-space: pre-wrap;
      word-break: break-word;
    }
  </style>
  <script crossorigin src="https://unpkg.com/react@18/umd/react.production.min.js"></script>
  <script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js"></script>
  <script crossorigin src="https://unpkg.com/@babel/standalone@7/babel.min.js"></script>
</head>
<body>
  <div id="__preview_error_bar"></div>
  <div id="root"></div>
  <script>
    function __showPreviewError(msg) {
      var bar = document.getElementById('__preview_error_bar');
      if (bar) {
        bar.textContent = 'Preview Error: ' + msg;
        bar.style.display = 'block';
      }
    }
    window.onerror = function(message, source, lineno, colno, error) {
      var detail = (error && error.message) ? error.message : String(message);
      if (lineno) detail += ' (line ' + lineno + ')';
      __showPreviewError(detail);
      return false;
    };
    window.addEventListener('unhandledrejection', function(e) {
      __showPreviewError(e.reason && e.reason.message ? e.reason.message : String(e.reason));
    });
  </script>
  <script type="text/babel" data-presets="env,react">
${safeJsxWithHooks}

;(function() {
  try {
    var rootEl = document.getElementById('root');
    if (typeof App === 'undefined') {
      throw new Error('Component App() is not defined in src/App.jsx.');
    }
    var root = ReactDOM.createRoot(rootEl);
    root.render(React.createElement(App));
  } catch (err) {
    __showPreviewError(err && err.message ? err.message : String(err));
  }
})();
  </script>
</body>
</html>`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}

/* ---------------- Main Page Component ---------------- */

export default function AIAppBuilderPage() {
  const [hydrated, setHydrated] = useState(false);
  const [currentView, setCurrentView] = useState<ViewState>('home');

  // Home inputs
  const [promptInput, setPromptInput] = useState('');
  const [selectedFramework, setSelectedFramework] = useState<Framework>('html');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savedApiKey, setSavedApiKey] = useState('');
  const [keyErrorText, setKeyErrorText] = useState('');
  const [keyShakeTick, setKeyShakeTick] = useState(0);
  const [showOptionalKeyRow, setShowOptionalKeyRow] = useState(false);

  // Server & Supabase sync state
  const [supabaseMode, setSupabaseMode] = useState(false);
  const [hasServerApiKey, setHasServerApiKey] = useState(false);
  const supabaseModeRef = useRef(false);
  const hasServerApiKeyRef = useRef(false);

  // IDE & project state
  const [project, setProject] = useState<ProjectState>(createEmptyProject);
  const [centerMode, setCenterMode] = useState<CenterMode>('preview');
  const [activeMobileTab, setActiveMobileTab] = useState<MobileTab>('preview');
  const [followUpInput, setFollowUpInput] = useState('');
  const [iframeLoadedKey, setIframeLoadedKey] = useState<number>(0);
  const [filePulseMap, setFilePulseMap] = useState<Record<string, number>>({});

  // History state & refs
  const [historyRecords, setHistoryRecords] = useState<ProjectHistoryRecord[]>([]);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [currentHistoryId, setCurrentHistoryId] = useState<string | null>(null);
  const currentHistoryIdRef = useRef<string | null>(null);

  useEffect(() => {
    currentHistoryIdRef.current = currentHistoryId;
  }, [currentHistoryId]);

  useEffect(() => {
    supabaseModeRef.current = supabaseMode;
  }, [supabaseMode]);

  useEffect(() => {
    hasServerApiKeyRef.current = hasServerApiKey;
  }, [hasServerApiKey]);

  async function refreshHistoryList() {
    if (supabaseModeRef.current) {
      try {
        const res = await fetch('/api/projects', { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as {
            supabaseConfigured?: boolean;
            hasServerApiKey?: boolean;
            projects?: ProjectHistoryRecord[];
          };
          if (data.supabaseConfigured && Array.isArray(data.projects)) {
            setHistoryRecords(data.projects);
            return;
          }
        } else {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          if (errData.error && errData.error.toLowerCase().includes('active_file')) {
            console.warn('Supabase active_file schema warning:', errData.error);
            setHistoryRecords([]);
            return;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes('active_file')) {
          console.warn('Supabase active_file schema warning:', msg);
          setHistoryRecords([]);
          return;
        }
        // Fall through to local IndexedDB if server fetch fails
      }
    }
    try {
      const all = await idbGetAllProjects();
      setHistoryRecords(all);
    } catch {
      // IndexedDB unavailable: history section simply shows the empty state.
    }
  }

  async function saveProjectToHistory(snapshotInput: ProjectState, now: number): Promise<void> {
    if (supabaseModeRef.current) return;
    try {
      if (typeof window === 'undefined' || !snapshotInput.prompt) return;
      const snapshot = normalizeProjectForHistory(snapshotInput);
      let id = currentHistoryIdRef.current;
      let createdAt = now;
      let pinned = false;
      let pinnedAt: number | undefined = undefined;
      if (id) {
        const existing = await idbGetProject(id);
        if (existing) {
          createdAt = existing.createdAt;
          pinned = existing.pinned ?? false;
          pinnedAt = existing.pinnedAt;
        } else {
          id = null;
        }
      }
      if (!id) {
        id = makeId();
        createdAt = now;
      }
      const record: ProjectHistoryRecord = {
        id,
        title:
          snapshot.title && snapshot.title !== 'Untitled App'
            ? snapshot.title
            : snapshot.prompt.slice(0, 48) || 'Untitled App',
        framework: snapshot.framework,
        prompt: snapshot.prompt,
        createdAt,
        updatedAt: now,
        pinned,
        pinnedAt,
        project: snapshot,
      };
      await idbPutProject(record);
      currentHistoryIdRef.current = id;
      setCurrentHistoryId(id);
      await refreshHistoryList();
    } catch {
      // History is best-effort: never break the build because of storage errors.
    }
  }

  async function handleOpenHistoryProject(record: ProjectHistoryRecord) {
    setOpenMenuId(null);
    if (!supabaseModeRef.current) {
      cancelActiveBuild();
    }

    let chosenRecord = record;
    if (supabaseModeRef.current) {
      try {
        const res = await fetch(`/api/projects?id=${encodeURIComponent(record.id)}`, {
          cache: 'no-store',
        });
        if (res.ok) {
          const data = (await res.json()) as { project?: ProjectHistoryRecord };
          if (data.project) {
            chosenRecord = data.project;
          }
        }
      } catch {
        // Use the clicked snapshot if refresh fails
      }
    }

    const restored = supabaseModeRef.current
      ? chosenRecord.project
      : normalizeProjectForHistory(chosenRecord.project);

    currentHistoryIdRef.current = chosenRecord.id;
    setCurrentHistoryId(chosenRecord.id);
    setProject({ ...restored, previewKey: restored.previewKey || 1 });
    setCenterMode('preview');
    setActiveMobileTab(restored.files.length > 0 ? 'preview' : 'chat');
    setCurrentView('ide');
  }

  async function handleTogglePin(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    setOpenMenuId(null);
    if (supabaseModeRef.current) {
      const target = historyRecords.find((r) => r.id === id);
      const nextPinned = !(target?.pinned ?? false);
      try {
        await fetch(`/api/projects?id=${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pinned: nextPinned }),
        });
      } catch {
        // Best-effort
      }
      await refreshHistoryList();
      return;
    }

    try {
      const existing = await idbGetProject(id);
      if (!existing) return;
      const nextPinned = !existing.pinned;
      const updated: ProjectHistoryRecord = {
        ...existing,
        pinned: nextPinned,
        pinnedAt: nextPinned ? new Date().getTime() : undefined,
      };
      await idbPutProject(updated);
    } catch {
      // Best-effort storage
    }
    await refreshHistoryList();
  }

  async function handleDeleteHistoryProject(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    setOpenMenuId(null);
    if (supabaseModeRef.current) {
      try {
        await fetch(`/api/projects?id=${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
      } catch {
        // Still refresh list below
      }
      if (currentHistoryIdRef.current === id) {
        currentHistoryIdRef.current = null;
        setCurrentHistoryId(null);
      }
      await refreshHistoryList();
      return;
    }

    try {
      await idbDeleteProject(id);
    } catch {
      // still refresh the list below
    }
    if (currentHistoryIdRef.current === id) {
      currentHistoryIdRef.current = null;
      setCurrentHistoryId(null);
    }
    await refreshHistoryList();
  }

  // Refs for cancellation & DOM control
  const homeTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const followUpTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const keyInputRef = useRef<HTMLInputElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef<number>(0);
  const projectRef = useRef<ProjectState>(project);

  useEffect(() => {
    projectRef.current = project;
  }, [project]);

  // Initial load: check Supabase server config + restore saved API key & project
  useEffect(() => {
    let active = true;

    async function initialize() {
      let localParsed: PersistedData | null = null;
      try {
        const storedKey = localStorage.getItem(STORAGE_KEY_API) || '';
        if (storedKey && active) {
          setSavedApiKey(storedKey);
          setApiKeyInput(storedKey);
        }
        const rawProject = localStorage.getItem(STORAGE_KEY_PROJECT);
        if (rawProject) {
          localParsed = JSON.parse(rawProject) as PersistedData;
        }
      } catch {
        // Ignore malformed localStorage
      }

      let isSupabase = false;
      let serverProjects: ProjectHistoryRecord[] = [];

      try {
        const res = await fetch('/api/projects', { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as {
            supabaseConfigured?: boolean;
            hasServerApiKey?: boolean;
            projects?: ProjectHistoryRecord[];
          };
          if (active) {
            const hasKey = Boolean(data.hasServerApiKey);
            setHasServerApiKey(hasKey);
            hasServerApiKeyRef.current = hasKey;
          }
          if (data.supabaseConfigured) {
            isSupabase = true;
            serverProjects = Array.isArray(data.projects) ? data.projects : [];
          }
        } else {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          if (errData.error && errData.error.toLowerCase().includes('active_file')) {
            console.warn('Supabase active_file schema warning:', errData.error);
            isSupabase = true;
            serverProjects = [];
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes('active_file')) {
          console.warn('Supabase active_file schema warning:', msg);
        }
        // Offline / server unreachable: fall back to local storage + IndexedDB
      }

      if (!active) return;

      if (isSupabase) {
        setSupabaseMode(true);
        supabaseModeRef.current = true;
        setHistoryRecords(serverProjects);

        const targetId = localParsed?.historyId ?? null;
        const matched = targetId ? serverProjects.find((p) => p.id === targetId) : undefined;
        let restoredRecord = matched;

        if (!restoredRecord && targetId) {
          try {
            const singleRes = await fetch(
              `/api/projects?id=${encodeURIComponent(targetId)}`,
              { cache: 'no-store' }
            );
            if (singleRes.ok) {
              const singleData = (await singleRes.json()) as {
                project?: ProjectHistoryRecord;
              };
              if (singleData.project) {
                restoredRecord = singleData.project;
              }
            }
          } catch {
            // ignore
          }
        }

        if (active && restoredRecord) {
          const safeActiveFile =
            restoredRecord.project.activeFile ?? restoredRecord.project.files?.[0]?.path ?? null;
          setProject({
            ...restoredRecord.project,
            activeFile: safeActiveFile,
          });
          setCurrentHistoryId(restoredRecord.id);
          currentHistoryIdRef.current = restoredRecord.id;
          if (localParsed?.currentView === 'ide' && restoredRecord.project.prompt) {
            setCurrentView('ide');
            setActiveMobileTab(restoredRecord.project.files.length > 0 ? 'preview' : 'chat');
          }
        } else if (active && localParsed?.project?.prompt && localParsed.currentView === 'ide') {
          const restored = localParsed.project;
          if (restored.status === 'building') {
            restored.status = restored.plan ? 'ready' : 'error';
            restored.phaseText = restored.plan ? 'Ready' : 'Interrupted';
          }
          setProject(restored);
          setCurrentView('ide');
          setActiveMobileTab(restored.files.length > 0 ? 'preview' : 'chat');
        }
      } else {
        setSupabaseMode(false);
        supabaseModeRef.current = false;

        if (localParsed && localParsed.project) {
          const restored = localParsed.project;
          // If page reloaded mid-build in local fallback mode, recover cleanly into retryable error state
          if (restored.status === 'building') {
            let recoveredAction: FailedAction | null = restored.failedAction;
            if (!recoveredAction) {
              if (!restored.plan) {
                recoveredAction = {
                  type: 'planner',
                  prompt: restored.prompt,
                  framework: restored.framework,
                };
              } else {
                const firstPending = restored.stepStatuses.findIndex((s) => s !== 'done');
                recoveredAction = {
                  type: 'buildStep',
                  stepIndex: firstPending >= 0 ? firstPending : 0,
                };
              }
            }
            restored.status = 'error';
            restored.phaseText = 'Interrupted';
            restored.errorMessage =
              'Build was interrupted by a page refresh. Press Retry to continue.';
            restored.failedAction = recoveredAction;
          }
          setProject(restored);
          setCurrentHistoryId(localParsed.historyId ?? null);
          currentHistoryIdRef.current = localParsed.historyId ?? null;
          if (localParsed.currentView === 'ide' && restored.prompt) {
            setCurrentView('ide');
            setActiveMobileTab(restored.files.length > 0 ? 'preview' : 'chat');
          }
        }

        try {
          const localAll = await idbGetAllProjects();
          if (active) setHistoryRecords(localAll);
        } catch {
          // ignore
        }
      }

      if (active) {
        setHydrated(true);
      }
    }

    void initialize();

    return () => {
      active = false;
    };
  }, []);

  // Poll Supabase every 2 seconds while an active project is building
  useEffect(() => {
    if (!hydrated || !supabaseMode || currentView !== 'ide') return;
    if (project.status !== 'building' || !currentHistoryId) return;

    let cancelled = false;
    let inFlight = false;

    async function pollProject() {
      if (cancelled || inFlight || !currentHistoryId) return;
      inFlight = true;
      try {
        const res = await fetch(`/api/projects?id=${encodeURIComponent(currentHistoryId)}`, {
          cache: 'no-store',
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { project?: ProjectHistoryRecord };
        const serverRecord = data.project;
        if (!serverRecord || cancelled) return;

        const prev = projectRef.current;
        const nextServer = serverRecord.project;

        // Pulse any new or modified files
        const prevMap = new Map(prev.files.map((f) => [f.path, f.content]));
        const changedPaths: string[] = [];
        for (const f of nextServer.files) {
          if (prevMap.get(f.path) !== f.content) {
            changedPaths.push(f.path);
          }
        }
        if (changedPaths.length > 0) {
          const now = new Date().getTime();
          setFilePulseMap((prevPulse) => {
            const nextPulse = { ...prevPulse };
            for (const p of changedPaths) {
              nextPulse[p] = now;
            }
            return nextPulse;
          });
        }

        const keptActiveFile =
          prev.activeFile && nextServer.files.some((f) => f.path === prev.activeFile)
            ? prev.activeFile
            : nextServer.files?.[0]?.path ?? null;

        const nextPreviewKey =
          changedPaths.length > 0
            ? prev.previewKey + 1
            : Math.max(prev.previewKey, nextServer.previewKey || 1);

        setProject({
          ...nextServer,
          previewKey: nextPreviewKey,
          activeFile: keptActiveFile,
        });

        setHistoryRecords((prevList) => {
          const idx = prevList.findIndex((item) => item.id === serverRecord.id);
          if (idx === -1) return [serverRecord, ...prevList];
          const copy = [...prevList];
          copy[idx] = serverRecord;
          return copy;
        });

        if (nextServer.status !== 'building') {
          if (nextServer.status === 'ready' && nextServer.phaseText !== 'Paused') {
            setActiveMobileTab('preview');
          }
          void refreshHistoryList();
        }
      } catch {
        // Ignore transient network errors during polling
      } finally {
        inFlight = false;
      }
    }

    const timer = setInterval(() => {
      void pollProject();
    }, 2000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [hydrated, supabaseMode, currentView, project.status, currentHistoryId]);

  // Keep Home "Your Projects" refreshed if any background build is active
  const hasBuildingInHistory = historyRecords.some((r) => r.project.status === 'building');
  useEffect(() => {
    if (!hydrated || !supabaseMode || currentView !== 'home' || !hasBuildingInHistory) return;

    let cancelled = false;
    const timer = setInterval(() => {
      if (!cancelled) {
        void refreshHistoryList();
      }
    }, 3000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [hydrated, supabaseMode, currentView, hasBuildingInHistory]);

  // Save project + current view on every change after hydration
  useEffect(() => {
    if (!hydrated) return;
    try {
      const payload: PersistedData = {
        currentView,
        project,
        historyId: currentHistoryId,
      };
      localStorage.setItem(STORAGE_KEY_PROJECT, JSON.stringify(payload));
    } catch {
      // Ignore quota errors
    }
  }, [hydrated, currentView, project, currentHistoryId]);

  // Auto-scroll chat panel when messages, plan, or status change
  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, [project.messages.length, project.status, project.phaseText, project.plan]);

  // Auto-resize Home textarea up to 160px
  useEffect(() => {
    const el = homeTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [promptInput]);

  // Auto-resize IDE follow-up textarea up to 110px
  useEffect(() => {
    const el = followUpTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 110)}px`;
  }, [followUpInput]);

  const isWorking = project.status === 'building';

  const previewSrcDoc = useMemo(() => {
    if (project.files.length === 0) return '';
    if (project.framework === 'html') {
      const htmlFile = project.files.find((f) => f.path === 'index.html') || project.files[0];
      return htmlFile?.content || '';
    }
    return buildReactPreviewHtml(project.files, project.title);
  }, [project.files, project.framework, project.title]);

  const activeFileObject = useMemo(() => {
    if (project.files.length === 0) return null;
    const targetPath = project.activeFile ?? project.files?.[0]?.path ?? null;
    return project.files.find((f) => f.path === targetPath) || project.files[0];
  }, [project.files, project.activeFile]);

  const activeFileLines = useMemo(() => {
    if (!activeFileObject) return [];
    return activeFileObject.content.split('\n');
  }, [activeFileObject]);

  function triggerFilePulse(paths: string[], now: number) {
    if (paths.length === 0) return;
    setFilePulseMap((prev) => {
      const next = { ...prev };
      for (const p of paths) {
        next[p] = now;
      }
      return next;
    });
  }

  function handleSaveKey() {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      localStorage.removeItem(STORAGE_KEY_API);
      setSavedApiKey('');
      setApiKeyInput('');
      return;
    }
    localStorage.setItem(STORAGE_KEY_API, trimmed);
    setSavedApiKey(trimmed);
    setApiKeyInput(trimmed);
    setKeyErrorText('');
  }

  function cancelActiveBuild() {
    try {
      abortControllerRef.current?.abort();
    } catch {
      // noop
    }
    abortControllerRef.current = null;
    sessionIdRef.current += 1;
  }

  function handleBackHome() {
    if (!supabaseModeRef.current) {
      cancelActiveBuild();
    }
    setOpenMenuId(null);
    setCurrentView('home');
    void refreshHistoryList();
  }

  async function runBuildSteps(
    sessionId: number,
    apiKey: string,
    startIndex: number,
    initialPlan: AppPlan,
    idea: string,
    framework: Framework,
    startingFiles: GeneratedFile[],
    signal?: AbortSignal
  ) {
    const controller = new AbortController();
    abortControllerRef.current = controller;
    if (signal?.aborted) {
      controller.abort();
    } else if (signal) {
      signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    let workingFiles = [...startingFiles];
    const useServerProxy = hasServerApiKeyRef.current || Boolean(apiKey);

    try {
      for (let i = startIndex; i < initialPlan.steps.length; i++) {
        if (sessionIdRef.current !== sessionId || controller.signal.aborted) return;

        const step = initialPlan.steps[i];
        const stepLabel = `Building step ${i + 1} of ${initialPlan.steps.length}: ${step.title}`;

        setProject((prev) => {
          const nextStatuses = [...prev.stepStatuses];
          nextStatuses[i] = 'active';
          return {
            ...prev,
            status: 'building',
            phaseText: stepLabel,
            errorMessage: null,
            failedAction: null,
            stepStatuses: nextStatuses,
          };
        });

        const builderPayload = {
          idea,
          framework,
          plan: initialPlan,
          currentStepIndex: i,
          currentStep: step,
          completedSteps: initialPlan.steps.slice(0, i).map((s) => s.title),
          currentFiles: workingFiles,
        };

        const userContent = `${JSON.stringify(builderPayload)}\n\nReturn complete files for this step.`;

        let result: BuilderResponse;
        try {
          result = await callAIJson<BuilderResponse>(
            apiKey,
            BUILDER_SYSTEM_PROMPT,
            userContent,
            0.45,
            isBuilderResponseValid,
            controller.signal,
            useServerProxy
          );
        } catch (err) {
          if (isAbortError(err, controller.signal) || sessionIdRef.current !== sessionId) return;
          const msg = err instanceof Error ? err.message : 'Something went wrong while building this step.';
          setProject((prev) => {
            const nextStatuses = [...prev.stepStatuses];
            nextStatuses[i] = 'error';
            return {
              ...prev,
              status: 'error',
              phaseText: 'Error',
              errorMessage: msg,
              failedAction: { type: 'buildStep', stepIndex: i },
              stepStatuses: nextStatuses,
            };
          });
          return;
        }

        if (sessionIdRef.current !== sessionId || controller.signal.aborted) return;

        const { merged, changedPaths } = mergeFiles(workingFiles, result.files, framework);
        workingFiles = merged;
        triggerFilePulse(changedPaths, new Date().getTime());

        const nextStatuses = [...projectRef.current.stepStatuses];
        nextStatuses[i] = 'done';
        const defaultActive =
          projectRef.current.activeFile && workingFiles.some((f) => f.path === projectRef.current.activeFile)
            ? projectRef.current.activeFile
            : framework === 'react'
              ? workingFiles.find((f) => f.path === 'src/App.jsx')?.path || workingFiles[0]?.path || null
              : workingFiles[0]?.path || null;

        const nextProject: ProjectState = {
          ...projectRef.current,
          files: workingFiles,
          activeFile: defaultActive,
          stepStatuses: nextStatuses,
          previewKey: projectRef.current.previewKey + 1,
          messages: [
            ...projectRef.current.messages,
            {
              id: makeId(),
              role: 'ai',
              text: result.explanation,
            },
          ],
        };

        setProject(nextProject);
        await saveProjectToHistory(nextProject, new Date().getTime());
      }

      if (sessionIdRef.current !== sessionId || controller.signal.aborted) return;

      const finalReadyProject: ProjectState = {
        ...projectRef.current,
        status: 'ready',
        phaseText: 'Ready',
        errorMessage: null,
        failedAction: null,
        messages: [
          ...projectRef.current.messages,
          {
            id: makeId(),
            role: 'ai',
            text: 'Your app is ready. Want any changes? Just tell me in the chat.',
          },
        ],
      };

      setProject(finalReadyProject);
      await saveProjectToHistory(finalReadyProject, new Date().getTime());

      setActiveMobileTab('preview');
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }

  async function startInitialBuild(idea: string, framework: Framework, existingMessages?: ChatMessage[]) {
    const apiKey = savedApiKey || localStorage.getItem(STORAGE_KEY_API) || '';
    const initialMessages: ChatMessage[] = existingMessages ?? [
      { id: makeId(), role: 'user', text: idea },
    ];

    if (supabaseModeRef.current) {
      cancelActiveBuild();
      currentHistoryIdRef.current = null;
      setCurrentHistoryId(null);

      setProject({
        prompt: idea,
        framework,
        title: 'Untitled App',
        files: [],
        plan: null,
        stepStatuses: [],
        messages: initialMessages,
        status: 'building',
        phaseText: 'Thinking',
        errorMessage: null,
        failedAction: null,
        previewKey: 1,
        activeFile: null,
      });
      setCenterMode('preview');
      setCurrentView('ide');
      setActiveMobileTab('chat');

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (apiKey) headers['x-openrouter-key'] = apiKey;

        const res = await fetch('/api/build', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            type: 'initial',
            prompt: idea,
            framework,
          }),
        });
        const data = (await res.json()) as {
          projectId?: string;
          project?: ProjectHistoryRecord;
          error?: string;
        };
        if (!res.ok || !data.projectId) {
          throw new Error(data.error || 'Failed to start background build.');
        }

        currentHistoryIdRef.current = data.projectId;
        setCurrentHistoryId(data.projectId);
        if (data.project) {
          setProject(data.project.project);
        }
        void refreshHistoryList();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to start build.';
        setProject((prev) => ({
          ...prev,
          status: 'error',
          phaseText: 'Error',
          errorMessage: msg,
          failedAction: { type: 'planner', prompt: idea, framework },
        }));
      }
      return;
    }

    // Local offline fallback (IndexedDB + /api/build proxy)
    cancelActiveBuild();
    const sessionId = sessionIdRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    currentHistoryIdRef.current = null;
    setCurrentHistoryId(null);

    setProject({
      prompt: idea,
      framework,
      title: 'Untitled App',
      files: [],
      plan: null,
      stepStatuses: [],
      messages: initialMessages,
      status: 'building',
      phaseText: 'Thinking',
      errorMessage: null,
      failedAction: null,
      previewKey: 1,
      activeFile: null,
    });
    setCenterMode('preview');
    setCurrentView('ide');
    setActiveMobileTab('chat');

    try {
      await sleep(600, controller.signal);
      if (sessionIdRef.current !== sessionId || controller.signal.aborted) return;

      setProject((prev) => ({
        ...prev,
        phaseText: 'Creating your plan',
      }));

      const frameworkFileHint =
        framework === 'html'
          ? 'Framework: HTML (single file "index.html").'
          : 'Framework: React (three files: "index.html", "src/App.jsx", "src/index.css").';

      const plannerUserContent = `App idea: ${idea}\n${frameworkFileHint}`;

      const plan = await callAIJson<AppPlan>(
        apiKey,
        PLANNER_SYSTEM_PROMPT,
        plannerUserContent,
        0.7,
        isPlanValid,
        controller.signal,
        true
      );

      if (sessionIdRef.current !== sessionId || controller.signal.aborted) return;

      const normalizedSteps: PlanStep[] = plan.steps.map((s) => ({
        title: s.title,
        goal: s.goal,
        files: Array.isArray(s.files) ? s.files : [],
      }));

      const cleanPlan: AppPlan = {
        ...plan,
        steps: normalizedSteps,
      };

      const initialStepStatuses: StepStatus[] = normalizedSteps.map((_, idx) =>
        idx === 0 ? 'active' : 'pending'
      );

      const planSnapshot: ProjectState = {
        prompt: idea,
        framework,
        title: cleanPlan.title || 'Untitled App',
        files: [],
        plan: cleanPlan,
        stepStatuses: initialStepStatuses,
        messages: initialMessages,
        status: 'building',
        phaseText: 'Creating your plan',
        errorMessage: null,
        failedAction: null,
        previewKey: 1,
        activeFile: null,
      };

      setProject(planSnapshot);
      await saveProjectToHistory(planSnapshot, new Date().getTime());

      await runBuildSteps(
        sessionId,
        apiKey,
        0,
        cleanPlan,
        idea,
        framework,
        [],
        controller.signal
      );
    } catch (err) {
      if (isAbortError(err, controller.signal) || sessionId !== sessionIdRef.current) return;
      const msg = err instanceof Error ? err.message : 'Failed to create app plan.';
      setProject((prev) => ({
        ...prev,
        status: 'error',
        phaseText: 'Error',
        errorMessage: msg,
        failedAction: { type: 'planner', prompt: idea, framework },
      }));
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }

  async function runFollowUpEdit(userMessage: string, appendUserBubble: boolean) {
    const snap = projectRef.current;
    if (!snap.plan) return;

    const apiKey = savedApiKey || localStorage.getItem(STORAGE_KEY_API) || '';

    if (supabaseModeRef.current && currentHistoryIdRef.current) {
      const projectId = currentHistoryIdRef.current;
      const updatedMessages = appendUserBubble
        ? [...snap.messages, { id: makeId(), role: 'user' as const, text: userMessage }]
        : snap.messages;

      setProject((prev) => ({
        ...prev,
        messages: updatedMessages,
        status: 'building',
        phaseText: 'Thinking',
        errorMessage: null,
        failedAction: null,
      }));

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (apiKey) headers['x-openrouter-key'] = apiKey;

        const res = await fetch('/api/build', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            type: 'edit',
            projectId,
            prompt: userMessage,
            framework: snap.framework,
            appendUserBubble,
          }),
        });
        const data = (await res.json()) as {
          project?: ProjectHistoryRecord;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || 'Failed to start follow-up edit.');
        }
        if (data.project) {
          setProject(data.project.project);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to apply requested change.';
        setProject((prev) => ({
          ...prev,
          status: 'error',
          phaseText: 'Error',
          errorMessage: msg,
          failedAction: { type: 'followup', userMessage },
        }));
      }
      return;
    }

    // Local offline fallback
    if (!apiKey && !hasServerApiKeyRef.current) {
      setProject((prev) => ({
        ...prev,
        status: 'error',
        phaseText: 'Error',
        errorMessage:
          'OpenRouter API key is not configured on the server. Add an optional key on the Home page.',
        failedAction: { type: 'followup', userMessage },
      }));
      return;
    }

    cancelActiveBuild();
    const sessionId = sessionIdRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const updatedMessages = appendUserBubble
      ? [...snap.messages, { id: makeId(), role: 'user' as const, text: userMessage }]
      : snap.messages;

    setProject((prev) => ({
      ...prev,
      messages: updatedMessages,
      status: 'building',
      phaseText: 'Thinking',
      errorMessage: null,
      failedAction: null,
    }));

    try {
      await sleep(350, controller.signal);
      if (sessionIdRef.current !== sessionId || controller.signal.aborted) return;

      setProject((prev) => ({
        ...prev,
        phaseText: 'Updating files',
      }));

      const last6 = updatedMessages.slice(-6).map((m) => ({
        role: m.role,
        text: m.text,
      }));

      const pendingSteps = snap.plan.steps
        .filter((_, idx) => snap.stepStatuses[idx] === 'pending')
        .map((s) => s.title);

      const payload = {
        idea: snap.prompt,
        framework: snap.framework,
        plan: snap.plan,
        currentFiles: snap.files,
        recentMessages: last6,
        pendingSteps,
        userRequest: userMessage,
      };

      const isContinueRequest =
        /^(continue|resume)$/i.test(userMessage.trim()) && pendingSteps.length > 0;
      const instruction = `${JSON.stringify(payload)}\n\nApply the user's requested change.${
        isContinueRequest
          ? ` The user asked to continue a paused build. Prioritize the pending steps: ${pendingSteps.join(', ')}.`
          : ''
      } Return complete updated files for ALL files of this framework.`;

      const result = await callAIJson<BuilderResponse>(
        apiKey,
        BUILDER_SYSTEM_PROMPT,
        instruction,
        0.45,
        isBuilderResponseValid,
        controller.signal,
        true
      );

      if (sessionIdRef.current !== sessionId || controller.signal.aborted) return;

      const { merged, changedPaths } = mergeFiles(snap.files, result.files, snap.framework);
      triggerFilePulse(changedPaths, new Date().getTime());

      const nextProject: ProjectState = {
        ...snap,
        files: merged,
        phaseText: 'Refreshing preview',
        previewKey: snap.previewKey + 1,
        messages: [
          ...updatedMessages,
          {
            id: makeId(),
            role: 'ai',
            text: result.explanation,
          },
        ],
      };

      setProject(nextProject);
      await saveProjectToHistory(nextProject, new Date().getTime());

      await sleep(450, controller.signal);
      if (sessionIdRef.current !== sessionId || controller.signal.aborted) return;

      const readyProject: ProjectState = {
        ...nextProject,
        status: 'ready',
        phaseText: 'Ready',
        errorMessage: null,
        failedAction: null,
      };
      setProject(readyProject);
      await saveProjectToHistory(readyProject, new Date().getTime());
      setActiveMobileTab('preview');
    } catch (err) {
      if (isAbortError(err, controller.signal) || sessionIdRef.current !== sessionId) return;
      const msg = err instanceof Error ? err.message : 'Failed to apply requested change.';
      setProject((prev) => ({
        ...prev,
        status: 'error',
        phaseText: 'Error',
        errorMessage: msg,
        failedAction: { type: 'followup', userMessage },
      }));
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }

  async function handleStopBuild() {
    cancelActiveBuild();
    const current = projectRef.current;
    const activeIndex = current.stepStatuses.findIndex((s) => s === 'active');
    const activeTitle =
      activeIndex >= 0 && current.plan?.steps[activeIndex]
        ? current.plan.steps[activeIndex].title
        : null;
    const nextStepStatuses: StepStatus[] = current.stepStatuses.map((s) =>
      s === 'active' ? 'pending' : s
    );
    const stoppedText = activeTitle
      ? `Build paused during "${activeTitle}". Type "continue" or tell me what to change next.`
      : 'Build paused. Type "continue" or tell me what to change next.';

    const stoppedStatus = current.plan ? 'ready' : 'idle';
    const stoppedProject: ProjectState = {
      ...current,
      status: stoppedStatus,
      phaseText: 'Paused',
      stepStatuses: nextStepStatuses,
      errorMessage: null,
      failedAction: null,
      messages: [
        ...current.messages,
        {
          id: makeId(),
          role: 'ai',
          text: stoppedText,
        },
      ],
    };

    setProject(stoppedProject);

    if (supabaseModeRef.current && currentHistoryIdRef.current) {
      const id = currentHistoryIdRef.current;
      try {
        await fetch(`/api/projects?id=${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: stoppedStatus,
            phase_text: 'Paused',
            pauseMessage: current.plan ? stoppedText : undefined,
          }),
        });
        void refreshHistoryList();
      } catch {
        // Best-effort server stop
      }
    } else if (current.plan) {
      void saveProjectToHistory(stoppedProject, new Date().getTime());
    }

    if (!current.plan) {
      setCurrentView('home');
    }
  }

  async function handleRetry() {
    const snap = projectRef.current;
    const action = snap.failedAction;
    if (!action) return;

    const apiKey = savedApiKey || localStorage.getItem(STORAGE_KEY_API) || '';

    if (supabaseModeRef.current && currentHistoryIdRef.current) {
      const projectId = currentHistoryIdRef.current;
      setProject((prev) => ({
        ...prev,
        status: 'building',
        phaseText: 'Thinking',
        errorMessage: null,
      }));
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (apiKey) headers['x-openrouter-key'] = apiKey;

        const res = await fetch('/api/build', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            type: 'retry',
            projectId,
            prompt: snap.prompt,
            framework: snap.framework,
          }),
        });
        const data = (await res.json()) as {
          project?: ProjectHistoryRecord;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || 'Failed to retry build.');
        }
        if (data.project) {
          setProject(data.project.project);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to retry build.';
        setProject((prev) => ({
          ...prev,
          status: 'error',
          phaseText: 'Error',
          errorMessage: msg,
        }));
      }
      return;
    }

    if (action.type === 'planner') {
      await startInitialBuild(action.prompt, action.framework, snap.messages);
      return;
    }

    if (action.type === 'buildStep' && snap.plan) {
      cancelActiveBuild();
      const sessionId = sessionIdRef.current;
      const controller = new AbortController();
      abortControllerRef.current = controller;

      await runBuildSteps(
        sessionId,
        apiKey,
        action.stepIndex,
        snap.plan,
        snap.prompt,
        snap.framework,
        snap.files,
        controller.signal
      );
      return;
    }

    if (action.type === 'followup') {
      await runFollowUpEdit(action.userMessage, false);
    }
  }

  function handleHomeSubmit() {
    const idea = promptInput.trim();
    if (!idea) return;

    if (!hasServerApiKey && !savedApiKey) {
      setShowOptionalKeyRow(true);
      setKeyErrorText('Server OPENROUTER_API_KEY is not set. Add an optional fallback key below.');
      setKeyShakeTick((t) => t + 1);
      keyInputRef.current?.focus();
      return;
    }

    setKeyErrorText('');
    startInitialBuild(idea, selectedFramework);
  }

  function handleHomeTextareaKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleHomeSubmit();
    }
  }

  function handleFollowUpSubmit() {
    const msg = followUpInput.trim();
    if (!msg || isWorking || !project.plan) return;
    setFollowUpInput('');
    runFollowUpEdit(msg, true);
  }

  function handleFollowUpKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleFollowUpSubmit();
    }
  }

  function handleRefreshPreview() {
    setProject((prev) => ({
      ...prev,
      previewKey: prev.previewKey + 1,
    }));
  }

  if (!hydrated) {
    return <div className="min-h-screen bg-[#0A0A0F]" />;
  }

  /* ================= HOME VIEW ================= */
  if (currentView === 'home') {
    const isSendDisabled = !promptInput.trim();
    const isKeySavedAndUnchanged = Boolean(savedApiKey) && apiKeyInput.trim() === savedApiKey;

    return (
      <div className="min-h-screen bg-[#0A0A0F] text-[#F4F4F5] flex flex-col relative overflow-x-hidden">
        {/* Subtle grid texture + soft violet radial glow at top center */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[560px]"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(255, 255, 255, 0.03) 1px, transparent 1px), linear-gradient(to bottom, rgba(255, 255, 255, 0.03) 1px, transparent 1px)',
            backgroundSize: '48px 48px',
            maskImage: 'radial-gradient(ellipse 70% 65% at 50% 0%, #000 10%, transparent 78%)',
            WebkitMaskImage: 'radial-gradient(ellipse 70% 65% at 50% 0%, #000 10%, transparent 78%)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[540px]"
          style={{
            background:
              'radial-gradient(ellipse 65% 55% at 50% 0%, rgba(124, 108, 255, 0.18) 0%, rgba(157, 123, 255, 0.06) 45%, transparent 75%)',
          }}
        />

        {/* Top bar (64px) */}
        <header className="relative z-10 h-16 border-b border-white/10 bg-[#0A0A0F]/80 backdrop-blur-md px-4 sm:px-6 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-[10px] bg-gradient-to-br from-[#7C6CFF] to-[#9D7BFF] flex items-center justify-center shadow-[0_4px_18px_rgba(124,108,255,0.4)]">
              <SparklesIcon className="w-4 h-4 text-white" />
            </div>
            <span className="text-[16px] font-bold tracking-tight text-[#F4F4F5] whitespace-nowrap">
              AI App Builder
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden sm:inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-[#15151D]/90 border border-white/10 text-[#9C9CA8] whitespace-nowrap shadow-sm">
              Muse Ember 1.1 · OpenRouter
            </span>
          </div>
        </header>

        {/* Center content */}
        <main className="relative z-10 flex-1 flex flex-col items-center justify-center px-4 sm:px-6 pt-12 sm:pt-16 pb-10">
          <div className="w-full max-w-[768px] mx-auto flex flex-col items-center">
            <div
              className="animate-fadeUp mb-5 inline-flex items-center px-3.5 py-1 rounded-full text-xs font-medium bg-[#15151D]/90 border border-[#7C6CFF]/25 text-[#C4B5FD] shadow-[0_2px_12px_rgba(124,108,255,0.12)]"
              style={{ animationDelay: '0ms' }}
            >
              No-Code · Prompt to App
            </div>

            <h1
              className="animate-fadeUp text-center text-[36px] sm:text-[46px] font-bold tracking-tight leading-[1.1] text-[#F4F4F5] text-balance"
              style={{ animationDelay: '70ms' }}
            >
              What app do you want to{' '}
              <span className="bg-gradient-to-r from-[#7C6CFF] via-[#9D7BFF] to-[#C4B5FD] bg-clip-text text-transparent">
                build?
              </span>
            </h1>

            <p
              className="animate-fadeUp mt-4 text-center text-[15px] sm:text-[17px] text-[#9C9CA8] leading-relaxed max-w-[600px]"
              style={{ animationDelay: '140ms' }}
            >
              Describe your idea in plain words. AI will plan it, build it step by step, and show a live preview. No coding needed.
            </p>

            {/* THE CHAT BOX */}
            <div
              className="animate-fadeUp relative overflow-hidden w-full mt-8 bg-[#15151D]/95 backdrop-blur-md border border-[#232330] rounded-[24px] p-5 sm:p-6 shadow-[0_28px_80px_rgba(0,0,0,0.65),0_0_0_1px_rgba(255,255,255,0.02)] transition-all duration-200 focus-within:border-[#7C6CFF] focus-within:ring-2 focus-within:ring-[#7C6CFF]/25"
              style={{ animationDelay: '210ms' }}
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#7C6CFF]/55 to-transparent"
              />
              <textarea
                ref={homeTextareaRef}
                rows={3}
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={handleHomeTextareaKeyDown}
                placeholder="Describe your app idea... e.g. A to-do app with categories, priorities and a calendar view"
                aria-label="Describe your app idea"
                className="w-full bg-transparent text-[#F4F4F5] placeholder:text-[#6B6B78] text-[15px] leading-relaxed resize-none focus:outline-none max-h-[160px]"
              />

              <div className="mt-4 pt-3.5 border-t border-white/[0.08] flex items-center justify-between gap-3">
                {/* Framework selector */}
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-medium text-[#9C9CA8]">Framework</span>
                  <div
                    role="group"
                    aria-label="Framework selector"
                    className="inline-flex items-center p-1 rounded-full bg-[#0C0C12] border border-[#232330]"
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedFramework('html')}
                      className={`px-3.5 py-1 rounded-full text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                        selectedFramework === 'html'
                          ? 'bg-[#7C6CFF] text-white shadow-[0_2px_10px_rgba(124,108,255,0.35)]'
                          : 'text-[#9C9CA8] hover:text-[#F4F4F5]'
                      }`}
                    >
                      HTML
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedFramework('react')}
                      className={`px-3.5 py-1 rounded-full text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                        selectedFramework === 'react'
                          ? 'bg-[#7C6CFF] text-white shadow-[0_2px_10px_rgba(124,108,255,0.35)]'
                          : 'text-[#9C9CA8] hover:text-[#F4F4F5]'
                      }`}
                    >
                      React
                    </button>
                  </div>
                </div>

                {/* Right hint + circular Send button */}
                <div className="flex items-center gap-3">
                  <span className="hidden sm:inline text-xs text-[#9C9CA8] whitespace-nowrap">
                    Enter to build · Shift+Enter for new line
                  </span>
                  <button
                    type="button"
                    onClick={handleHomeSubmit}
                    disabled={isSendDisabled}
                    aria-label="Build app"
                    className={`w-10 h-10 rounded-full flex items-center justify-center transition-all shrink-0 ${
                      isSendDisabled
                        ? 'bg-[#232330] text-[#6B6B78] cursor-not-allowed'
                        : 'bg-gradient-to-br from-[#7C6CFF] to-[#9D7BFF] text-white shadow-[0_6px_22px_rgba(124,108,255,0.45)] hover:brightness-110 active:scale-95 cursor-pointer'
                    }`}
                  >
                    <ArrowUpIcon className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* Optional Fallback API Key row (hidden by default when server key is active) */}
            <div
              className="animate-fadeUp w-full mt-4"
              style={{ animationDelay: '280ms' }}
            >
              {hasServerApiKey && !showOptionalKeyRow && !savedApiKey ? (
                <div className="flex items-center justify-center">
                  <button
                    type="button"
                    onClick={() => setShowOptionalKeyRow(true)}
                    className="inline-flex items-center gap-1.5 text-xs text-[#6B6B78] hover:text-[#9C9CA8] transition-colors cursor-pointer"
                  >
                    <KeyIcon className="w-3.5 h-3.5" />
                    Use custom OpenRouter API key (optional)
                  </button>
                </div>
              ) : (
                <>
                  <div
                    key={keyShakeTick}
                    className={`w-full bg-[#121218]/90 backdrop-blur-sm border rounded-2xl px-4 py-2.5 flex items-center gap-3 shadow-[0_10px_30px_rgba(0,0,0,0.35)] transition-all ${
                      keyErrorText
                        ? 'border-[#F87171]/60 ring-2 ring-[#F87171]/15'
                        : 'border-[#232330] focus-within:border-[#7C6CFF] focus-within:ring-2 focus-within:ring-[#7C6CFF]/20'
                    } ${keyShakeTick > 0 ? 'animate-shake' : ''}`}
                  >
                    <KeyIcon className="w-4 h-4 text-[#9C9CA8] shrink-0" />
                    <input
                      ref={keyInputRef}
                      type="password"
                      value={apiKeyInput}
                      onChange={(e) => {
                        setApiKeyInput(e.target.value);
                        if (keyErrorText) setKeyErrorText('');
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSaveKey();
                        }
                      }}
                      placeholder={
                        hasServerApiKey
                          ? 'Optional custom OpenRouter API key override'
                          : 'Optional fallback OpenRouter API key'
                      }
                      aria-label="Optional OpenRouter API key"
                      autoComplete="off"
                      className="flex-1 min-w-0 bg-transparent text-sm text-[#F4F4F5] placeholder:text-[#6B6B78] focus:outline-none"
                    />

                    {isKeySavedAndUnchanged && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34D399] whitespace-nowrap shrink-0">
                        <span className="w-2 h-2 rounded-full bg-[#34D399]" />
                        Key saved
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={handleSaveKey}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium text-[#F4F4F5] bg-[#1C1C26] hover:bg-[#262634] border border-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Save
                    </button>
                  </div>

                  {keyErrorText && (
                    <p className="mt-2 px-1 text-xs font-medium text-[#F87171]">
                      {keyErrorText}
                    </p>
                  )}
                </>
              )}
            </div>

            {/* Your Projects (Supabase DB / IndexedDB Fallback) */}
            <section
              className="animate-fadeUp w-full mt-10"
              style={{ animationDelay: '340ms' }}
            >
              <div className="flex items-center justify-between gap-2 mb-3.5 px-1">
                <div className="flex items-center gap-2">
                  <HistoryIcon className="w-4 h-4 text-[#7C6CFF]" />
                  <h2 className="text-sm font-semibold text-[#F4F4F5]">Your Projects</h2>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-white/[0.06] border border-white/10 text-[#9C9CA8]">
                    {historyRecords.length}
                  </span>
                </div>
                <span className="text-[11px] text-[#6B6B78]">
                  {supabaseMode ? 'Synced with Supabase' : 'Saved locally in your browser'}
                </span>
              </div>

              {openMenuId && (
                <div
                  className="fixed inset-0 z-40"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenMenuId(null);
                  }}
                />
              )}

              {historyRecords.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#232330] bg-[#121218]/60 px-4 py-8 text-center">
                  <p className="text-sm font-medium text-[#9C9CA8]">No saved projects yet</p>
                  <p className="mt-1 text-xs text-[#6B6B78]">
                    Build an app above and it will appear here automatically.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {historyRecords.map((record) => {
                    const isCurrent = record.id === currentHistoryId;
                    const isMenuOpen = openMenuId === record.id;
                    const totalSteps = record.project.plan?.steps.length ?? 0;
                    const doneSteps = record.project.stepStatuses.filter((s) => s === 'done').length;
                    const isRecordBuilding = record.project.status === 'building';

                    return (
                      <div
                        key={record.id}
                        onClick={() => {
                          void handleOpenHistoryProject(record);
                        }}
                        className={`relative w-full text-left p-3.5 rounded-2xl bg-[#15151D]/90 border transition flex items-start gap-3 cursor-pointer ${
                          isCurrent
                            ? 'border-[#7C6CFF]/45 ring-1 ring-[#7C6CFF]/20'
                            : 'border-[#232330] hover:border-[#7C6CFF]/40'
                        }`}
                      >
                        <div
                          className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${
                            record.framework === 'react'
                              ? 'bg-blue-500/10 border-blue-500/25 text-blue-400'
                              : 'bg-orange-500/10 border-orange-500/25 text-orange-400'
                          }`}
                        >
                          <CodeIcon className="w-4 h-4" />
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="truncate text-sm font-medium text-[#F4F4F5]">
                              {record.title}
                            </span>
                            {record.pinned && (
                              <span
                                title="Pinned"
                                className="inline-flex items-center text-[#C4B5FD] shrink-0"
                              >
                                <PinIcon className="w-3.5 h-3.5" />
                              </span>
                            )}
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/10 text-[#9C9CA8] uppercase">
                              {record.framework}
                            </span>
                            {isRecordBuilding && (
                              <span className="inline-flex items-center gap-1.5 text-[10px] px-2 py-0.5 rounded-full bg-[#FBBF24]/15 border border-[#FBBF24]/30 text-[#FBBF24] font-medium">
                                <span className="w-1.5 h-1.5 rounded-full bg-[#FBBF24] animate-pulseDot" />
                                Building
                              </span>
                            )}
                            {isCurrent && (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#7C6CFF]/25 border border-[#7C6CFF]/40 text-[#C4B5FD] font-medium">
                                Current
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-[#9C9CA8] line-clamp-1">
                            {record.prompt}
                          </p>
                          <p className="mt-1.5 text-[11px] text-[#6B6B78]">
                            {formatRelativeTime(record.updatedAt)} · {record.project.files.length} files
                            {totalSteps > 0 ? ` · ${doneSteps}/${totalSteps} steps` : ''}
                          </p>
                        </div>

                        <div
                          className="relative shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenMenuId((prev) => (prev === record.id ? null : record.id));
                            }}
                            aria-label="Project options"
                            className="p-1.5 rounded-lg text-[#9C9CA8] hover:text-[#F4F4F5] hover:bg-white/[0.06] transition-colors cursor-pointer"
                          >
                            <DotsVerticalIcon className="w-4 h-4" />
                          </button>

                          {isMenuOpen && (
                            <div className="absolute right-0 top-9 z-50 w-36 rounded-xl bg-[#181822] border border-[#2A2A38] shadow-[0_16px_40px_rgba(0,0,0,0.6)] py-1 animate-fadeUp-fast">
                              <button
                                type="button"
                                onClick={(e) => handleTogglePin(record.id, e)}
                                className="w-full px-3 py-2 text-left text-xs font-medium text-[#E4E4E7] hover:bg-white/[0.06] flex items-center gap-2 transition-colors cursor-pointer"
                              >
                                <PinIcon className="w-3.5 h-3.5 text-[#9C9CA8]" />
                                {record.pinned ? 'Unpin' : 'Pin'}
                              </button>
                              <button
                                type="button"
                                onClick={(e) => handleDeleteHistoryProject(record.id, e)}
                                className="w-full px-3 py-2 text-left text-xs font-medium text-[#FCA5A5] hover:bg-[#F87171]/10 flex items-center gap-2 transition-colors cursor-pointer"
                              >
                                <TrashIcon className="w-3.5 h-3.5" />
                                Delete
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </main>

        <footer className="relative z-10 py-5 text-center text-xs text-[#6B6B78]">
          Powered by OpenRouter · Meta Muse Ember 1.1 (free)
        </footer>
      </div>
    );
  }

  /* ================= IDE VIEW ================= */
  const showShimmerOverlay =
    previewSrcDoc.length > 0 && (iframeLoadedKey !== project.previewKey);

  return (
    <div className="h-dvh bg-[#0A0A0F] text-[#F4F4F5] flex flex-col overflow-hidden animate-fadeUp-fast">
      {/* IDE Top Bar (56px) */}
      <header className="h-14 border-b border-white/10 bg-[#0A0A0F]/85 backdrop-blur-md px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-3 shrink-0">
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
          <button
            type="button"
            onClick={handleBackHome}
            aria-label="Back to Home"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium text-[#9C9CA8] hover:text-[#F4F4F5] hover:bg-white/[0.06] transition-colors shrink-0 cursor-pointer"
          >
            <ArrowLeftIcon className="w-4 h-4" />
            <span className="hidden sm:inline">Home</span>
          </button>

          <div className="h-4 w-px bg-white/10 shrink-0" />

          <h1 className="text-sm sm:text-[15px] font-semibold text-[#F4F4F5] truncate min-w-0">
            {project.title || 'Untitled App'}
          </h1>

          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#15151D] border border-[#232330] text-[#9C9CA8] shrink-0 whitespace-nowrap">
            {project.framework === 'react' ? 'React' : 'HTML'}
          </span>
        </div>

        {/* Status Pill */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => handleBackHome()}
            disabled={isWorking}
            title="All projects"
            aria-label="All projects"
            className="p-2 rounded-lg border border-white/10 bg-[#15151D] text-[#9C9CA8] hover:text-[#F4F4F5] hover:border-[#7C6CFF]/40 transition-colors disabled:opacity-40 cursor-pointer"
          >
            <HistoryIcon className="w-4 h-4" />
          </button>
          <div>
            {project.status === 'building' && (
              <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-medium bg-[#FBBF24]/10 border border-[#FBBF24]/25 text-[#FBBF24] whitespace-nowrap">
                <span className="w-2 h-2 rounded-full bg-[#FBBF24] animate-pulseDot" />
                Building...
              </span>
            )}
            {project.status === 'ready' && (
              <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-medium bg-[#34D399]/10 border border-[#34D399]/25 text-[#34D399] whitespace-nowrap">
                <span className="w-2 h-2 rounded-full bg-[#34D399]" />
                {project.phaseText === 'Paused' ? 'Paused' : 'Ready'}
              </span>
            )}
            {project.status === 'error' && (
              <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-medium bg-[#F87171]/10 border border-[#F87171]/25 text-[#F87171] whitespace-nowrap">
                <span className="w-2 h-2 rounded-full bg-[#F87171]" />
                Error
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Top Indeterminate Progress Track while building */}
      {project.status === 'building' && (
        <div className="h-[3px] w-full bg-white/[0.04] overflow-hidden shrink-0" aria-hidden="true">
          <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-[#7C6CFF] via-[#9D7BFF] to-[#7C6CFF] animate-progressSlide" />
        </div>
      )}

      {/* Mobile Segmented Tab Bar */}
      <div className="lg:hidden px-3 py-2 border-b border-white/10 bg-[#121218] shrink-0">
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#0A0A0F] border border-[#232330]">
          {(['preview', 'chat', 'files'] as MobileTab[]).map((tab) => {
            const label = tab === 'preview' ? 'Preview' : tab === 'chat' ? 'Chat' : 'Files';
            const isActive = activeMobileTab === tab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveMobileTab(tab)}
                className={`py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#7C6CFF] text-white shadow-sm'
                    : 'text-[#9C9CA8] hover:text-[#F4F4F5]'
                }`}
              >
                {label}
                {tab === 'files' && project.files.length > 0 ? ` (${project.files.length})` : ''}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main 3-Column Workspace */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* LEFT — FILES PANEL (230px) */}
        <aside
          className={`${
            activeMobileTab === 'files' ? 'flex' : 'hidden'
          } lg:flex flex-col w-full lg:w-[230px] flex-1 lg:flex-none min-h-0 bg-[#121218] lg:border-r border-white/10 shrink-0`}
        >
          <div className="h-11 px-3.5 border-b border-white/10 flex items-center justify-between shrink-0">
            <span className="text-xs font-semibold text-[#9C9CA8] tracking-wide">
              Files
            </span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-[#1A1A24] border border-white/[0.08] text-[#9C9CA8]">
              {project.files.length}
            </span>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {project.files.length === 0 ? (
              <div className="px-2.5 py-6 text-center text-xs text-[#6B6B78] leading-relaxed">
                Files will appear here as AI builds your app.
              </div>
            ) : (
              project.files.map((file) => {
                const isSelected = activeFileObject?.path === file.path && centerMode === 'code';
                const pulseKey = filePulseMap[file.path] || 0;
                return (
                  <button
                    key={`${file.path}-${pulseKey}`}
                    type="button"
                    onClick={() => {
                      setProject((prev) => ({ ...prev, activeFile: file.path }));
                      setCenterMode('code');
                      setActiveMobileTab('preview');
                    }}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left text-xs transition-all cursor-pointer ${
                      pulseKey > 0 ? 'animate-filePulse' : ''
                    } ${
                      isSelected
                        ? 'bg-[#7C6CFF]/15 text-[#F4F4F5] border border-[#7C6CFF]/40 shadow-[0_2px_10px_rgba(124,108,255,0.12)]'
                        : 'text-[#C4C4CE] hover:bg-white/[0.05] hover:text-[#F4F4F5] border border-transparent'
                    }`}
                  >
                    <FileIcon className={`w-4 h-4 shrink-0 ${getFileColorClass(file.path)}`} />
                    <span className="truncate font-mono text-[12px]">{file.path}</span>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* CENTER — PREVIEW / CODE PANEL (flex-1) */}
        <section
          className={`${
            activeMobileTab === 'preview' ? 'flex' : 'hidden'
          } lg:flex flex-col flex-1 min-w-0 min-h-0 bg-[#0D0D12]`}
        >
          {/* Toolbar */}
          <div className="h-11 px-3 border-b border-white/10 bg-[#121218] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="inline-flex items-center p-0.5 rounded-lg bg-[#0A0A0F] border border-[#232330] shrink-0">
                <button
                  type="button"
                  onClick={() => setCenterMode('preview')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    centerMode === 'preview'
                      ? 'bg-[#7C6CFF] text-white shadow-sm'
                      : 'text-[#9C9CA8] hover:text-[#F4F4F5]'
                  }`}
                >
                  <EyeIcon className="w-3.5 h-3.5" />
                  Preview
                </button>
                <button
                  type="button"
                  onClick={() => setCenterMode('code')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    centerMode === 'code'
                      ? 'bg-[#7C6CFF] text-white shadow-sm'
                      : 'text-[#9C9CA8] hover:text-[#F4F4F5]'
                  }`}
                >
                  <CodeIcon className="w-3.5 h-3.5" />
                  Code
                </button>
              </div>

              {centerMode === 'code' && activeFileObject && (
                <span className="text-xs font-mono text-[#9C9CA8] truncate">
                  {activeFileObject.path}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={handleRefreshPreview}
              aria-label="Refresh preview"
              title="Refresh preview"
              className="p-1.5 rounded-lg text-[#9C9CA8] hover:text-[#F4F4F5] hover:bg-white/[0.06] transition-colors shrink-0 cursor-pointer"
            >
              <RefreshIcon className="w-4 h-4" />
            </button>
          </div>

          {/* Center Content */}
          <div className="flex-1 min-h-0 p-2.5 sm:p-3 flex flex-col">
            {centerMode === 'preview' ? (
              previewSrcDoc ? (
                <div className="flex-1 min-h-0 flex flex-col rounded-2xl overflow-hidden border border-[#232330] bg-[#15151D] shadow-[0_24px_64px_rgba(0,0,0,0.6),0_0_0_1px_rgba(255,255,255,0.03)]">
                  {/* Fake browser chrome bar */}
                  <div className="h-9 px-3 bg-[#15151D] border-b border-white/10 flex items-center justify-between gap-3 shrink-0">
                    <div className="flex items-center gap-1.5 shrink-0" aria-hidden="true">
                      <span className="w-2.5 h-2.5 rounded-full bg-white/15" />
                      <span className="w-2.5 h-2.5 rounded-full bg-white/15" />
                      <span className="w-2.5 h-2.5 rounded-full bg-white/15" />
                    </div>

                    <div className="px-3 py-0.5 rounded-md bg-[#0A0A0F] border border-white/[0.07] text-[11px] font-mono text-[#9C9CA8] truncate">
                      preview / index.html
                    </div>

                    <button
                      type="button"
                      onClick={handleRefreshPreview}
                      aria-label="Reload preview frame"
                      className="p-1 rounded text-[#9C9CA8] hover:text-[#F4F4F5] transition-colors shrink-0 cursor-pointer"
                    >
                      <RefreshIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Iframe viewport */}
                  <div className="relative flex-1 min-h-0 bg-white">
                    <iframe
                      key={project.previewKey}
                      srcDoc={previewSrcDoc}
                      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
                      title="Preview"
                      onLoad={() => setIframeLoadedKey(project.previewKey)}
                      className={`w-full h-full border-0 transition-opacity duration-300 ${
                        showShimmerOverlay ? 'opacity-0' : 'opacity-100'
                      }`}
                    />

                    {showShimmerOverlay && (
                      <div className="absolute inset-0 bg-[#121218] animate-shimmer flex items-center justify-center">
                        <span className="text-xs font-medium text-[#9C9CA8]">
                          Loading preview...
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div
                  className={`flex-1 min-h-0 rounded-2xl border border-[#232330] bg-[#121218] shadow-[0_20px_56px_rgba(0,0,0,0.45)] flex flex-col items-center justify-center p-6 text-center ${
                    isWorking ? 'animate-shimmer' : ''
                  }`}
                >
                  <div className="w-11 h-11 rounded-2xl bg-[#1A1A24] border border-white/10 flex items-center justify-center mb-3 text-[#9C9CA8]">
                    <EyeIcon className="w-5 h-5" />
                  </div>
                  <p className="text-sm font-medium text-[#9C9CA8]">
                    Your preview will appear here
                  </p>
                  {isWorking && (
                    <p className="text-xs text-[#6B6B78] mt-1.5">
                      Generating initial layout...
                    </p>
                  )}
                </div>
              )
            ) : activeFileObject ? (
              <div className="flex-1 min-h-0 rounded-2xl border border-[#232330] bg-[#0D0D12] shadow-[0_20px_56px_rgba(0,0,0,0.45)] overflow-auto">
                <div className="min-w-max py-3 font-mono text-[12.5px] leading-6">
                  {activeFileLines.map((line, idx) => (
                    <div
                      key={idx}
                      className="flex hover:bg-white/[0.03] px-3"
                    >
                      <span className="w-11 pr-4 text-right text-[#525260] select-none tabular-nums shrink-0">
                        {idx + 1}
                      </span>
                      <span className="text-[#E4E4E7] whitespace-pre">{line || ' '}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex-1 min-h-0 rounded-2xl border border-[#232330] bg-[#0D0D12] shadow-[0_20px_56px_rgba(0,0,0,0.45)] flex flex-col items-center justify-center p-6 text-center">
                <div className="w-11 h-11 rounded-2xl bg-[#1A1A24] border border-white/10 flex items-center justify-center mb-3 text-[#9C9CA8]">
                  <CodeIcon className="w-5 h-5" />
                </div>
                <p className="text-sm font-medium text-[#9C9CA8]">
                  No files generated yet
                </p>
              </div>
            )}
          </div>
        </section>

        {/* RIGHT — CHAT PANEL (370px) */}
        <aside
          className={`${
            activeMobileTab === 'chat' ? 'flex' : 'hidden'
          } lg:flex flex-col w-full lg:w-[370px] flex-1 lg:flex-none min-h-0 bg-[#121218] lg:border-l border-white/10 shrink-0`}
        >
          <div className="h-11 px-4 border-b border-white/10 bg-[#121218]/90 backdrop-blur-sm flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-semibold text-[#F4F4F5] tracking-wide shrink-0">
              AI Chat
            </span>
            <span
              key={project.phaseText || project.status}
              className="text-[11px] font-medium text-[#9C9CA8] truncate ml-2 min-w-0 animate-statusFade"
            >
              {project.status === 'building'
                ? `${project.phaseText || 'Thinking'}...`
                : project.status === 'ready'
                  ? project.phaseText === 'Paused'
                    ? 'Paused'
                    : 'Ready'
                  : project.status === 'error'
                    ? 'Paused'
                    : 'Idle'}
            </span>
          </div>

          {/* Scrollable Messages -> Plan Card -> Live Status Card -> Error Card */}
          <div ref={chatScrollRef} className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3">
            {/* 1. Chat Messages */}
            {project.messages.map((msg) =>
              msg.role === 'user' ? (
                <div key={msg.id} className="flex justify-end animate-fadeUp-fast">
                  <div className="max-w-[88%] rounded-2xl rounded-br-sm px-3.5 py-2.5 text-[13px] leading-relaxed bg-gradient-to-br from-[#7C6CFF] to-[#9D7BFF] text-white shadow-[0_6px_20px_rgba(124,108,255,0.28)]">
                    {msg.text}
                  </div>
                </div>
              ) : (
                <div key={msg.id} className="flex justify-start items-start gap-2.5 animate-fadeUp-fast">
                  <div className="w-6 h-6 rounded-full bg-[#7C6CFF]/15 border border-[#7C6CFF]/30 flex items-center justify-center shrink-0 mt-0.5">
                    <SparklesIcon className="w-3.5 h-3.5 text-[#9D7BFF]" />
                  </div>
                  <div className="max-w-[88%] rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-[13px] leading-relaxed bg-[#15151D]/80 backdrop-blur-md border border-[#232330] text-[#E4E4E7] shadow-[0_8px_24px_rgba(0,0,0,0.3)]">
                    {msg.text}
                  </div>
                </div>
              )
            )}

            {/* 2. Plan Card (below all messages) */}
            {project.plan && (
              <div className="relative overflow-hidden bg-[#15151D] border border-[#232330] rounded-2xl p-3.5 shadow-[0_14px_36px_rgba(0,0,0,0.45)] animate-fadeUp">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#7C6CFF]/70 to-transparent"
                />
                <div className="flex items-start justify-between gap-2.5">
                  <div className="text-sm font-semibold text-[#F4F4F5] leading-snug min-w-0">
                    {project.plan.title}
                  </div>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-[#7C6CFF]/15 border border-[#7C6CFF]/30 text-[#C4B5FD] shrink-0 whitespace-nowrap">
                    {project.stepStatuses.filter((s) => s === 'done').length}/{project.plan.steps.length} steps
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-[#9C9CA8] leading-relaxed line-clamp-2">
                  {project.plan.summary}
                </p>

                <div className="mt-3 pt-2.5 border-t border-white/[0.07] space-y-1.5">
                  {project.plan.steps.map((step, idx) => {
                    const st = project.stepStatuses[idx] || 'pending';
                    return (
                      <div
                        key={idx}
                        style={{ animationDelay: `${idx * 60}ms` }}
                        className={`flex items-start gap-2.5 px-2.5 py-1.5 rounded-xl border transition-colors animate-fadeUp-fast ${
                          st === 'active'
                            ? 'bg-[#7C6CFF]/12 border-[#7C6CFF]/35'
                            : 'border-transparent'
                        }`}
                      >
                        <div className="w-5 h-5 flex items-center justify-center shrink-0 mt-0.5">
                          {st === 'active' && (
                            <span className="w-4 h-4 rounded-full border-2 border-[#7C6CFF]/25 border-t-[#7C6CFF] animate-spinRing" />
                          )}
                          {st === 'done' && (
                            <span className="w-4 h-4 rounded-full bg-[#34D399]/15 text-[#34D399] flex items-center justify-center animate-checkPop">
                              <CheckIcon className="w-3 h-3" />
                            </span>
                          )}
                          {st === 'error' && (
                            <span className="w-4 h-4 rounded-full bg-[#F87171]/20 text-[#F87171] text-[10px] font-bold flex items-center justify-center">
                              !
                            </span>
                          )}
                          {st === 'pending' && (
                            <span className="w-4 h-4 rounded-full bg-white/[0.06] text-[#9C9CA8] text-[10px] font-medium tabular-nums flex items-center justify-center">
                              {idx + 1}
                            </span>
                          )}
                        </div>
                        <span
                          className={`text-xs leading-snug ${
                            st === 'active'
                              ? 'text-[#F4F4F5] font-semibold'
                              : st === 'done'
                                ? 'text-[#D4D4DC]'
                                : st === 'error'
                                  ? 'text-[#FCA5A5]'
                                  : 'text-[#7C7C8A]'
                          }`}
                        >
                          {step.title}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 3. Live Status Card (below Plan Card, only while building) */}
            {project.status === 'building' && (
              <div className="relative overflow-hidden bg-[#15151D] border border-[#7C6CFF]/35 rounded-2xl px-3.5 py-3 shadow-[0_14px_36px_rgba(0,0,0,0.45)] flex items-center gap-3 animate-fadeUp-fast">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#7C6CFF]/75 to-transparent animate-glowPulse"
                />
                <div className="relative w-4 h-4 shrink-0">
                  <span className="absolute inset-0 rounded-full border-2 border-[#7C6CFF]/20" />
                  <span className="absolute inset-0 rounded-full border-2 border-transparent border-t-[#7C6CFF] animate-spinRing" />
                </div>
                <div className="min-w-0 flex-1 flex items-center flex-wrap gap-1.5">
                  <div key={project.phaseText || 'Thinking'} className="animate-statusFade min-w-0">
                    <span className="text-xs font-medium text-shimmer break-words">
                      {project.phaseText || 'Thinking'}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 shrink-0" aria-hidden="true">
                    <span className="w-1 h-1 rounded-full bg-[#9D7BFF] typing-dot-1" />
                    <span className="w-1 h-1 rounded-full bg-[#9D7BFF] typing-dot-2" />
                    <span className="w-1 h-1 rounded-full bg-[#9D7BFF] typing-dot-3" />
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleStopBuild}
                  aria-label="Stop building"
                  title="Stop building"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-[#EF4444]/15 hover:bg-[#EF4444]/25 border border-[#EF4444]/35 text-[#FCA5A5] transition-colors shrink-0 cursor-pointer"
                >
                  <StopIcon className="w-3 h-3" />
                  Stop
                </button>
              </div>
            )}

            {/* 4. Error Card (below Status Card) */}
            {project.status === 'error' && project.errorMessage && (
              <div className="bg-[#F87171]/10 border border-[#F87171]/30 rounded-2xl p-3.5 space-y-2.5 animate-fadeUp-fast">
                <p className="text-xs text-[#FCA5A5] leading-relaxed">
                  {project.errorMessage}
                </p>
                {project.failedAction && (
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="px-3.5 py-1.5 rounded-lg bg-[#F87171] hover:bg-[#EF4444] text-white text-xs font-medium transition-colors cursor-pointer"
                  >
                    Retry
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Bottom Mini Chat Box */}
          <div className="p-3 border-t border-white/10 bg-[#121218] shrink-0">
            <div className="bg-[#15151D]/85 backdrop-blur-md border border-[#232330] rounded-2xl p-2.5 shadow-[0_10px_30px_rgba(0,0,0,0.4)] flex items-end gap-2 transition-all focus-within:border-[#7C6CFF] focus-within:ring-2 focus-within:ring-[#7C6CFF]/20">
              <textarea
                ref={followUpTextareaRef}
                rows={2}
                value={followUpInput}
                onChange={(e) => setFollowUpInput(e.target.value)}
                onKeyDown={handleFollowUpKeyDown}
                disabled={!project.plan}
                placeholder={
                  isWorking
                    ? 'AI is building... press the stop button to interrupt'
                    : 'Tell AI what to change... e.g. make the header blue and add a dark mode toggle'
                }
                aria-label="Tell AI what to change"
                className="flex-1 min-w-0 bg-transparent text-[13px] text-[#F4F4F5] placeholder:text-[#6B6B78] leading-relaxed resize-none focus:outline-none max-h-[110px] disabled:opacity-50"
              />
              {isWorking ? (
                <button
                  type="button"
                  onClick={handleStopBuild}
                  aria-label="Stop building"
                  title="Stop building"
                  className="w-9 h-9 rounded-full flex items-center justify-center transition-all shrink-0 bg-[#EF4444] hover:bg-[#DC2626] text-white shadow-[0_4px_16px_rgba(239,68,68,0.4)] active:scale-95 cursor-pointer"
                >
                  <StopIcon className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleFollowUpSubmit}
                  disabled={!followUpInput.trim() || !project.plan}
                  aria-label="Send change request"
                  className={`w-9 h-9 rounded-full flex items-center justify-center transition-all shrink-0 ${
                    !followUpInput.trim() || !project.plan
                      ? 'bg-[#232330] text-[#6B6B78] cursor-not-allowed'
                      : 'bg-gradient-to-br from-[#7C6CFF] to-[#9D7BFF] text-white shadow-[0_4px_16px_rgba(124,108,255,0.4)] hover:brightness-110 active:scale-95 cursor-pointer'
                  }`}
                >
                  <ArrowUpIcon className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
