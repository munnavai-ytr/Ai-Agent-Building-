import { NextRequest, NextResponse } from 'next/server';
import { abortProjectBuild } from '@/lib/build-registry';
import { BuildStatus, makeId } from '@/lib/builder-shared';
import {
  deleteProjectById,
  fetchAllProjects,
  fetchProjectById,
  insertProjectMessage,
  isSupabaseConfigured,
  isValidProjectId,
  patchActiveStepsToPending,
  patchProjectRow,
  SupabaseProjectRow,
} from '@/lib/supabase-rest';

export const dynamic = 'force-dynamic';

const VALID_STATUSES: ReadonlySet<BuildStatus> = new Set(['idle', 'building', 'ready', 'error']);

export async function GET(req: NextRequest) {
  const hasServerApiKey = Boolean(process.env.OPENROUTER_API_KEY?.trim());

  if (!isSupabaseConfigured()) {
    return NextResponse.json({
      supabaseConfigured: false,
      hasServerApiKey,
      projects: [],
      project: null,
    });
  }

  const id = req.nextUrl.searchParams.get('id');

  try {
    if (id !== null) {
      if (!isValidProjectId(id)) {
        return NextResponse.json({ error: 'Invalid project id.' }, { status: 400 });
      }
      const project = await fetchProjectById(id);
      if (!project) {
        return NextResponse.json({ error: 'Project not found.' }, { status: 404 });
      }
      return NextResponse.json({
        supabaseConfigured: true,
        hasServerApiKey,
        project,
      });
    }

    const projects = await fetchAllProjects();
    return NextResponse.json({
      supabaseConfigured: true,
      hasServerApiKey,
      projects,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch projects from Supabase.';
    if (message.toLowerCase().includes('active_file')) {
      console.warn('Supabase active_file schema mismatch in GET /api/projects:', message);
      return NextResponse.json({
        supabaseConfigured: true,
        hasServerApiKey,
        projects: [],
        project: null,
      });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id');
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: 'Invalid or missing project id.' }, { status: 400 });
  }

  abortProjectBuild(id);

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ ok: true, supabaseConfigured: false });
  }

  try {
    await deleteProjectById(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to delete project.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id');
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: 'Invalid or missing project id.' }, { status: 400 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Request body must be an object.' }, { status: 400 });
  }

  if (typeof body.status === 'string' && body.status !== 'building') {
    abortProjectBuild(id);
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ ok: true, supabaseConfigured: false });
  }

  try {
    const nowIso = new Date().toISOString();
    const patch: Partial<SupabaseProjectRow> = {};

    if (typeof body.status === 'string') {
      if (!VALID_STATUSES.has(body.status as BuildStatus)) {
        return NextResponse.json({ error: 'Invalid status value.' }, { status: 400 });
      }
      patch.status = body.status as BuildStatus;
      patch.updated_at = nowIso;
      if (body.status !== 'error') {
        patch.error_message = null;
        patch.failed_action = null;
      }
    }

    if (typeof body.phase_text === 'string') {
      patch.phase_text = body.phase_text.slice(0, 200);
      patch.updated_at = nowIso;
    }

    if (typeof body.pinned === 'boolean') {
      patch.pinned = body.pinned;
      patch.pinned_at = body.pinned ? nowIso : null;
    }

    if (typeof body.preview_key === 'number' && Number.isFinite(body.preview_key)) {
      patch.preview_key = Math.max(1, Math.floor(body.preview_key));
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: 'No valid fields to update.' }, { status: 400 });
    }

    await patchProjectRow(id, patch);

    if (patch.status === 'ready' && patch.phase_text === 'Paused') {
      await patchActiveStepsToPending(id);
      if (typeof body.pauseMessage === 'string' && body.pauseMessage.trim()) {
        await insertProjectMessage({
          id: makeId(),
          project_id: id,
          role: 'ai',
          text: body.pauseMessage.trim().slice(0, 1000),
          created_at: nowIso,
        });
      }
    }

    const updated = await fetchProjectById(id);
    if (!updated) {
      return NextResponse.json({ error: 'Project not found.' }, { status: 404 });
    }

    return NextResponse.json({ ok: true, project: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to update project.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
