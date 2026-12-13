import { createHash, randomUUID } from 'crypto';
import {
  AppPlan,
  BuildStatus,
  ChatMessage,
  FailedAction,
  Framework,
  GeneratedFile,
  PlanStep,
  ProjectHistoryRecord,
  ProjectState,
  StepStatus,
} from './builder-shared';

export interface SupabaseProjectRow {
  id: string;
  title: string;
  framework: Framework;
  prompt: string;
  summary?: string | null;
  design_style?: string | null;
  features?: string[] | null;
  status: BuildStatus;
  phase_text: string;
  error_message: string | null;
  failed_action?: FailedAction | null;
  preview_key?: number;
  pinned: boolean;
  pinned_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SupabaseStepRow {
  id: string;
  project_id: string;
  step_index: number;
  title: string;
  goal: string;
  files?: string[];
  status: StepStatus;
}

export interface SupabaseFileRow {
  id: string;
  project_id: string;
  path: string;
  content: string;
  updated_at: string;
}

export interface SupabaseMessageRow {
  id: string;
  project_id: string;
  role: 'user' | 'ai';
  text: string;
  created_at: string;
}

function getSupabaseConfig(): { url: string; anonKey: string } | null {
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || '';
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || '';
  if (!rawUrl || !anonKey) return null;
  if (!/^https?:\/\//i.test(rawUrl)) return null;
  return {
    url: rawUrl.replace(/\/+$/, ''),
    anonKey,
  };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfig() !== null;
}

export function isValidProjectId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
}

function parseTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum > 1000000000) {
      return asNum;
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

async function supabaseRequest<T>(
  path: string,
  init: RequestInit = {},
  extraHeaders: Record<string, string> = {}
): Promise<T> {
  const cfg = getSupabaseConfig();
  if (!cfg) {
    throw new Error('Supabase environment variables are not configured.');
  }

  const res = await fetch(`${cfg.url}/rest/v1/${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      apikey: cfg.anonKey,
      Authorization: `Bearer ${cfg.anonKey}`,
      'Content-Type': 'application/json',
      ...extraHeaders,
      ...(init.headers as Record<string, string> | undefined),
    },
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase REST error (${res.status}): ${text || res.statusText}`);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  if (!text) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toDeterministicUuid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex').slice(0, 32).split('');
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const s = hex.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

function ensureUuid(value: string): string {
  return UUID_RE.test(value) ? value : toDeterministicUuid(value);
}

export function makeFileRowId(projectId: string, path: string): string {
  return toDeterministicUuid(`${projectId}__file_${path}`);
}

export function makeStepRowId(projectId: string, stepIndex: number): string {
  return toDeterministicUuid(`${projectId}__step_${stepIndex}`);
}

// Cache columns rejected by PostgREST PGRST204 per table so writes automatically adapt to the live Supabase schema
const unsupportedColumnsByTable = new Map<string, Set<string>>();

function stripUnsupportedColumns(
  table: string,
  payload: Record<string, unknown> | Array<Record<string, unknown>>
): Record<string, unknown> | Array<Record<string, unknown>> {
  const unsupported = unsupportedColumnsByTable.get(table);
  if (!unsupported || unsupported.size === 0) return payload;
  const cleanRow = (row: Record<string, unknown>) => {
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (!unsupported.has(k)) {
        copy[k] = v;
      }
    }
    return copy;
  };
  return Array.isArray(payload) ? payload.map(cleanRow) : cleanRow(payload);
}

function extractMissingColumnFromError(err: unknown): string | null {
  const msg = err instanceof Error ? err.message : String(err);
  if (!msg.includes('PGRST204') && !/could not find the ['"].+?['"] column/i.test(msg)) {
    return null;
  }
  const match = msg.match(/Could not find the ['"]([a-zA-Z0-9_]+)['"] column/i);
  return match?.[1] ?? null;
}

async function supabaseWriteWithColumnFallback(
  table: string,
  path: string,
  method: 'POST' | 'PATCH',
  payload: Record<string, unknown> | Array<Record<string, unknown>>,
  extraHeaders: Record<string, string>
): Promise<void> {
  let currentPayload = stripUnsupportedColumns(table, payload);
  for (let attempt = 0; attempt < 15; attempt++) {
    if (!Array.isArray(currentPayload) && Object.keys(currentPayload).length === 0) {
      return;
    }
    try {
      await supabaseRequest<unknown>(
        path,
        {
          method,
          body: JSON.stringify(currentPayload),
        },
        extraHeaders
      );
      return;
    } catch (err) {
      const missingCol = extractMissingColumnFromError(err);
      if (!missingCol) {
        throw err;
      }
      let set = unsupportedColumnsByTable.get(table);
      if (!set) {
        set = new Set<string>();
        unsupportedColumnsByTable.set(table, set);
      }
      if (set.has(missingCol)) {
        throw err;
      }
      set.add(missingCol);
      currentPayload = stripUnsupportedColumns(table, currentPayload);
    }
  }
}

export async function upsertProjectRow(row: Partial<SupabaseProjectRow> & { id: string }): Promise<void> {
  await supabaseWriteWithColumnFallback(
    'projects',
    'projects?on_conflict=id',
    'POST',
    row as Record<string, unknown>,
    { Prefer: 'resolution=merge-duplicates,return=minimal' }
  );
}

export async function patchProjectRow(id: string, patch: Partial<SupabaseProjectRow>): Promise<void> {
  await supabaseWriteWithColumnFallback(
    'projects',
    `projects?id=eq.${encodeURIComponent(id)}`,
    'PATCH',
    patch as Record<string, unknown>,
    { Prefer: 'return=minimal' }
  );
}

export async function deleteProjectSteps(projectId: string): Promise<void> {
  await supabaseRequest<unknown>(`project_steps?project_id=eq.${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
}

export async function deleteProjectFiles(projectId: string): Promise<void> {
  await supabaseRequest<unknown>(`project_files?project_id=eq.${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
}

export async function upsertProjectSteps(rows: SupabaseStepRow[]): Promise<void> {
  if (rows.length === 0) return;
  await supabaseWriteWithColumnFallback(
    'project_steps',
    'project_steps?on_conflict=id',
    'POST',
    rows as unknown as Array<Record<string, unknown>>,
    { Prefer: 'resolution=merge-duplicates,return=minimal' }
  );
}

export async function patchActiveStepsToPending(projectId: string): Promise<void> {
  await supabaseRequest<unknown>(
    `project_steps?project_id=eq.${encodeURIComponent(projectId)}&status=eq.active`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status: 'pending' }),
    },
    { Prefer: 'return=minimal' }
  );
}

export async function upsertProjectFiles(rows: SupabaseFileRow[]): Promise<void> {
  if (rows.length === 0) return;
  await supabaseWriteWithColumnFallback(
    'project_files',
    'project_files?on_conflict=id',
    'POST',
    rows as unknown as Array<Record<string, unknown>>,
    { Prefer: 'resolution=merge-duplicates,return=minimal' }
  );
}

export async function insertProjectMessage(row: SupabaseMessageRow): Promise<void> {
  const normalizedRow: SupabaseMessageRow = {
    ...row,
    id: ensureUuid(row.id || randomUUID()),
  };
  await supabaseWriteWithColumnFallback(
    'project_messages',
    'project_messages?on_conflict=id',
    'POST',
    normalizedRow as unknown as Record<string, unknown>,
    { Prefer: 'resolution=merge-duplicates,return=minimal' }
  );
}

export async function isProjectStillBuilding(projectId: string): Promise<boolean> {
  try {
    const rows = await supabaseRequest<Array<{ id: string; status: BuildStatus }>>(
      `projects?id=eq.${encodeURIComponent(projectId)}&select=id,status`
    );
    return Array.isArray(rows) && rows.length > 0 && rows[0].status === 'building';
  } catch {
    return false;
  }
}

function sortFilesForFramework(files: GeneratedFile[], framework: Framework): GeneratedFile[] {
  const order = framework === 'react' ? ['index.html', 'src/App.jsx', 'src/index.css'] : ['index.html'];
  const byPath = new Map<string, GeneratedFile>();
  for (const f of files) {
    byPath.set(f.path, f);
  }
  const result: GeneratedFile[] = [];
  for (const p of order) {
    const found = byPath.get(p);
    if (found) {
      result.push(found);
      byPath.delete(p);
    }
  }
  for (const remaining of byPath.values()) {
    result.push(remaining);
  }
  return result;
}

function assembleProjectRecord(
  row: SupabaseProjectRow,
  stepRows: SupabaseStepRow[],
  fileRows: SupabaseFileRow[],
  messageRows: SupabaseMessageRow[]
): ProjectHistoryRecord {
  const framework: Framework = row.framework === 'react' ? 'react' : 'html';
  const sortedSteps = [...stepRows].sort((a, b) => a.step_index - b.step_index);

  const planSteps: PlanStep[] = sortedSteps.map((s) => ({
    title: s.title,
    goal: s.goal,
    files: Array.isArray(s.files) ? s.files : [],
  }));

  const plan: AppPlan | null =
    sortedSteps.length > 0 || row.summary
      ? {
          title: row.title || 'Untitled App',
          summary: row.summary || '',
          designStyle: row.design_style || undefined,
          features: Array.isArray(row.features) ? row.features : undefined,
          steps: planSteps,
        }
      : null;

  const stepStatuses: StepStatus[] = sortedSteps.map((s) => s.status);

  const files = sortFilesForFramework(
    fileRows.map((f) => ({ path: f.path, content: f.content })),
    framework
  );

  const sortedMessages = [...messageRows].sort((a, b) => {
    const ta = parseTimestamp(a.created_at, 0);
    const tb = parseTimestamp(b.created_at, 0);
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });

  const messages: ChatMessage[] = sortedMessages.map((m) => ({
    id: m.id,
    role: m.role === 'user' ? 'user' : 'ai',
    text: m.text,
  }));

  const now = Date.now();
  const createdAt = parseTimestamp(row.created_at, now);
  const updatedAt = parseTimestamp(row.updated_at, createdAt);
  const pinnedAt = row.pinned_at ? parseTimestamp(row.pinned_at, updatedAt) : undefined;

  let failedAction: FailedAction | null = row.failed_action ?? null;
  if (!failedAction && row.status === 'error') {
    if (sortedSteps.length === 0) {
      failedAction = { type: 'planner', prompt: row.prompt || '', framework };
    } else {
      const errIdx = sortedSteps.findIndex((s) => s.status === 'error');
      if (errIdx >= 0) {
        failedAction = { type: 'buildStep', stepIndex: errIdx };
      } else {
        const pendingIdx = sortedSteps.findIndex((s) => s.status !== 'done');
        if (pendingIdx >= 0) {
          failedAction = { type: 'buildStep', stepIndex: pendingIdx };
        } else {
          const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
          if (lastUserMsg) {
            failedAction = { type: 'followup', userMessage: lastUserMsg.text };
          }
        }
      }
    }
  }

  const project: ProjectState = {
    prompt: row.prompt || '',
    framework,
    title: row.title || 'Untitled App',
    files,
    plan,
    stepStatuses,
    messages,
    status: row.status || 'idle',
    phaseText: row.phase_text || '',
    errorMessage: row.error_message ?? null,
    failedAction,
    previewKey: typeof row.preview_key === 'number' && row.preview_key > 0 ? row.preview_key : 1,
    activeFile: files?.[0]?.path ?? null,
  };

  return {
    id: row.id,
    title: row.title || row.prompt?.slice(0, 48) || 'Untitled App',
    framework,
    prompt: row.prompt || '',
    createdAt,
    updatedAt,
    pinned: Boolean(row.pinned),
    pinnedAt,
    project,
  };
}

export async function fetchProjectById(id: string): Promise<ProjectHistoryRecord | null> {
  try {
    const encodedId = encodeURIComponent(id);
    const [projects, steps, files, messages] = await Promise.all([
      supabaseRequest<SupabaseProjectRow[]>(`projects?id=eq.${encodedId}&select=*`),
      supabaseRequest<SupabaseStepRow[]>(
        `project_steps?project_id=eq.${encodedId}&select=*&order=step_index.asc`
      ),
      supabaseRequest<SupabaseFileRow[]>(`project_files?project_id=eq.${encodedId}&select=*`),
      supabaseRequest<SupabaseMessageRow[]>(
        `project_messages?project_id=eq.${encodedId}&select=*&order=created_at.asc,id.asc`
      ),
    ]);

    if (!Array.isArray(projects) || projects.length === 0) {
      return null;
    }

    return assembleProjectRecord(projects[0], steps || [], files || [], messages || []);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('active_file')) {
      console.warn('Supabase active_file schema mismatch while fetching project:', msg);
      return null;
    }
    throw err;
  }
}

export async function fetchAllProjects(): Promise<ProjectHistoryRecord[]> {
  try {
    const projects = await supabaseRequest<SupabaseProjectRow[]>(
      'projects?select=*&order=pinned.desc,pinned_at.desc.nullslast,updated_at.desc'
    );
    if (!Array.isArray(projects) || projects.length === 0) {
      return [];
    }

    const [steps, files, messages] = await Promise.all([
      supabaseRequest<SupabaseStepRow[]>('project_steps?select=*&order=step_index.asc'),
      supabaseRequest<SupabaseFileRow[]>('project_files?select=*'),
      supabaseRequest<SupabaseMessageRow[]>('project_messages?select=*&order=created_at.asc,id.asc'),
    ]);

  const stepsByProject = new Map<string, SupabaseStepRow[]>();
  for (const s of steps || []) {
    const arr = stepsByProject.get(s.project_id) || [];
    arr.push(s);
    stepsByProject.set(s.project_id, arr);
  }

  const filesByProject = new Map<string, SupabaseFileRow[]>();
  for (const f of files || []) {
    const arr = filesByProject.get(f.project_id) || [];
    arr.push(f);
    filesByProject.set(f.project_id, arr);
  }

  const messagesByProject = new Map<string, SupabaseMessageRow[]>();
  for (const m of messages || []) {
    const arr = messagesByProject.get(m.project_id) || [];
    arr.push(m);
    messagesByProject.set(m.project_id, arr);
  }

  const records = projects.map((p) =>
    assembleProjectRecord(
      p,
      stepsByProject.get(p.id) || [],
      filesByProject.get(p.id) || [],
      messagesByProject.get(p.id) || []
    )
  );

  return records.sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    if (a.pinned && b.pinned) {
      const pinnedAtDiff = (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
      if (pinnedAtDiff !== 0) return pinnedAtDiff;
    }
    return b.updatedAt - a.updatedAt;
  });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('active_file')) {
      console.warn('Supabase active_file schema mismatch while fetching projects:', msg);
      return [];
    }
    throw err;
  }
}

export async function deleteProjectById(id: string): Promise<void> {
  const encodedId = encodeURIComponent(id);
  await Promise.all([
    supabaseRequest<unknown>(`project_files?project_id=eq.${encodedId}`, { method: 'DELETE' }),
    supabaseRequest<unknown>(`project_steps?project_id=eq.${encodedId}`, { method: 'DELETE' }),
    supabaseRequest<unknown>(`project_messages?project_id=eq.${encodedId}`, { method: 'DELETE' }),
  ]);
  await supabaseRequest<unknown>(`projects?id=eq.${encodedId}`, { method: 'DELETE' });
}
