import { after, NextRequest, NextResponse } from 'next/server';
import {
  clearProjectController,
  registerProjectController,
} from '@/lib/build-registry';
import {
  ApiRequestError,
  AppPlan,
  BUILDER_SYSTEM_PROMPT,
  BuilderResponse,
  ChatMessage,
  Framework,
  GeneratedFile,
  isAbortError,
  isBuilderResponseValid,
  isPlanValid,
  makeId,
  mergeFiles,
  OPENROUTER_MODEL,
  OPENROUTER_URL,
  parseJSON,
  PLANNER_SYSTEM_PROMPT,
  PlanStep,
  ProjectHistoryRecord,
} from '@/lib/builder-shared';
import {
  deleteProjectFiles,
  deleteProjectSteps,
  fetchProjectById,
  insertProjectMessage,
  isProjectStillBuilding,
  isSupabaseConfigured,
  isValidProjectId,
  makeFileRowId,
  makeStepRowId,
  patchProjectRow,
  upsertProjectFiles,
  upsertProjectRow,
  upsertProjectSteps,
} from '@/lib/supabase-rest';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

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

async function callOpenRouterServer(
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
        'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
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
    throw new ApiRequestError(
      'Network error while connecting to OpenRouter. Check your connection and press Retry.'
    );
  }

  if (response.status === 401) {
    throw new ApiRequestError(
      'Your OpenRouter API key looks invalid. Check OPENROUTER_API_KEY on the server.'
    );
  }
  if (response.status === 429) {
    throw new ApiRequestError(
      'The free model is busy or rate-limited right now. Wait a few seconds and press Retry.'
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
      `OpenRouter returned an unexpected response (HTTP ${response.status}). Press Retry to try again.`
    );
  }

  if (data && typeof data.error === 'object' && data.error !== null) {
    const errObj = data.error as Record<string, unknown>;
    const code = errObj.code;
    const msg = typeof errObj.message === 'string' ? errObj.message : 'OpenRouter API error.';
    if (code === 401 || /unauthorized|invalid.*key|auth/i.test(msg)) {
      throw new ApiRequestError(
        'Your OpenRouter API key looks invalid. Check OPENROUTER_API_KEY on the server.'
      );
    }
    if (code === 429 || /rate.?limit|busy|too many requests|quota/i.test(msg)) {
      throw new ApiRequestError(
        'The free model is busy or rate-limited right now. Wait a few seconds and press Retry.'
      );
    }
    throw new ApiRequestError(msg);
  }

  if (!response.ok) {
    throw new ApiRequestError(
      `OpenRouter request failed (HTTP ${response.status}). Press Retry to try again.`
    );
  }

  const choices = data.choices as Array<{ message?: { content?: string } }> | undefined;
  const content = choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ApiRequestError('The AI returned an empty response. Press Retry to try again.');
  }
  return content;
}

async function callAIServer(
  apiKey: string,
  systemPrompt: string,
  userContent: string,
  temperature: number,
  signal?: AbortSignal
): Promise<string> {
  return callOpenRouterServer(
    apiKey,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    temperature,
    signal
  );
}

async function callAIJsonServer<T>(
  apiKey: string,
  systemPrompt: string,
  userContent: string,
  temperature: number,
  validate: (data: unknown) => data is T,
  signal?: AbortSignal
): Promise<T> {
  const firstRaw = await callAIServer(apiKey, systemPrompt, userContent, temperature, signal);
  try {
    return parseJSON(firstRaw, validate);
  } catch (err) {
    if (isAbortError(err, signal)) {
      throw err;
    }
    const retryRaw = await callOpenRouterServer(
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
      throw new Error(
        'The AI returned malformed output twice. Press Retry to try this step again.'
      );
    }
  }
}

async function runBuildStepsInBackground(options: {
  projectId: string;
  apiKey: string;
  startIndex: number;
  plan: AppPlan;
  idea: string;
  framework: Framework;
  startingFiles: GeneratedFile[];
  initialPreviewKey: number;
  initialActiveFile: string | null;
  controller: AbortController;
}): Promise<void> {
  const {
    projectId,
    apiKey,
    startIndex,
    plan,
    idea,
    framework,
    startingFiles,
    controller,
  } = options;

  let workingFiles = [...startingFiles];
  let previewKey = options.initialPreviewKey;
  let activeFile = options.initialActiveFile;

  for (let i = startIndex; i < plan.steps.length; i++) {
    if (controller.signal.aborted) return;
    if (!(await isProjectStillBuilding(projectId))) return;

    const step = plan.steps[i];
    const stepLabel = `Building step ${i + 1} of ${plan.steps.length}: ${step.title}`;

    await Promise.all([
      patchProjectRow(projectId, {
        status: 'building',
        phase_text: stepLabel,
        error_message: null,
        failed_action: null,
        updated_at: new Date().toISOString(),
      }),
      upsertProjectSteps([
        {
          id: makeStepRowId(projectId, i),
          project_id: projectId,
          step_index: i,
          title: step.title,
          goal: step.goal,
          files: Array.isArray(step.files) ? step.files : [],
          status: 'active',
        },
      ]),
    ]);

    const builderPayload = {
      idea,
      framework,
      plan,
      currentStepIndex: i,
      currentStep: step,
      completedSteps: plan.steps.slice(0, i).map((s) => s.title),
      currentFiles: workingFiles,
    };

    const userContent = `${JSON.stringify(builderPayload)}\n\nReturn complete files for this step.`;

    let result: BuilderResponse;
    try {
      result = await callAIJsonServer<BuilderResponse>(
        apiKey,
        BUILDER_SYSTEM_PROMPT,
        userContent,
        0.45,
        isBuilderResponseValid,
        controller.signal
      );
    } catch (err) {
      if (isAbortError(err, controller.signal)) return;
      if (!(await isProjectStillBuilding(projectId))) return;

      const msg =
        err instanceof Error ? err.message : 'Something went wrong while building this step.';
      await Promise.all([
        upsertProjectSteps([
          {
            id: makeStepRowId(projectId, i),
            project_id: projectId,
            step_index: i,
            title: step.title,
            goal: step.goal,
            files: Array.isArray(step.files) ? step.files : [],
            status: 'error',
          },
        ]),
        patchProjectRow(projectId, {
          status: 'error',
          phase_text: 'Error',
          error_message: msg,
          failed_action: { type: 'buildStep', stepIndex: i },
          updated_at: new Date().toISOString(),
        }),
      ]);
      return;
    }

    if (controller.signal.aborted) return;
    if (!(await isProjectStillBuilding(projectId))) return;

    const { merged } = mergeFiles(workingFiles, result.files, framework);
    workingFiles = merged;
    previewKey += 1;

    activeFile =
      activeFile && workingFiles.some((f) => f.path === activeFile)
        ? activeFile
        : framework === 'react'
          ? workingFiles.find((f) => f.path === 'src/App.jsx')?.path || workingFiles[0]?.path || null
          : workingFiles[0]?.path || null;

    const nowIso = new Date().toISOString();

    await Promise.all([
      upsertProjectFiles(
        workingFiles.map((f) => ({
          id: makeFileRowId(projectId, f.path),
          project_id: projectId,
          path: f.path,
          content: f.content,
          updated_at: nowIso,
        }))
      ),
      upsertProjectSteps([
        {
          id: makeStepRowId(projectId, i),
          project_id: projectId,
          step_index: i,
          title: step.title,
          goal: step.goal,
          files: Array.isArray(step.files) ? step.files : [],
          status: 'done',
        },
      ]),
      insertProjectMessage({
        id: makeId(),
        project_id: projectId,
        role: 'ai',
        text: result.explanation,
        created_at: nowIso,
      }),
      patchProjectRow(projectId, {
        preview_key: previewKey,
        active_file: activeFile,
        updated_at: nowIso,
      }),
    ]);
  }

  if (controller.signal.aborted) return;
  if (!(await isProjectStillBuilding(projectId))) return;

  const readyIso = new Date().toISOString();
  await insertProjectMessage({
    id: makeId(),
    project_id: projectId,
    role: 'ai',
    text: 'Your app is ready. Want any changes? Just tell me in the chat.',
    created_at: readyIso,
  });
  await patchProjectRow(projectId, {
    status: 'ready',
    phase_text: 'Ready',
    error_message: null,
    failed_action: null,
    updated_at: readyIso,
  });
}

async function runInitialBuildInBackground(options: {
  projectId: string;
  apiKey: string;
  idea: string;
  framework: Framework;
}): Promise<void> {
  const { projectId, apiKey, idea, framework } = options;
  const controller = new AbortController();
  registerProjectController(projectId, controller);

  try {
    await sleep(400, controller.signal);
    if (controller.signal.aborted) return;
    if (!(await isProjectStillBuilding(projectId))) return;

    await patchProjectRow(projectId, {
      phase_text: 'Creating your plan',
      updated_at: new Date().toISOString(),
    });

    const frameworkFileHint =
      framework === 'html'
        ? 'Framework: HTML (single file "index.html").'
        : 'Framework: React (three files: "index.html", "src/App.jsx", "src/index.css").';

    const plannerUserContent = `App idea: ${idea}\n${frameworkFileHint}`;

    const plan = await callAIJsonServer<AppPlan>(
      apiKey,
      PLANNER_SYSTEM_PROMPT,
      plannerUserContent,
      0.7,
      isPlanValid,
      controller.signal
    );

    if (controller.signal.aborted) return;
    if (!(await isProjectStillBuilding(projectId))) return;

    const normalizedSteps: PlanStep[] = plan.steps.map((s) => ({
      title: s.title,
      goal: s.goal,
      files: Array.isArray(s.files) ? s.files : [],
    }));

    const cleanPlan: AppPlan = {
      ...plan,
      steps: normalizedSteps,
    };

    const nowIso = new Date().toISOString();

    await Promise.all([deleteProjectSteps(projectId), deleteProjectFiles(projectId)]);

    await Promise.all([
      patchProjectRow(projectId, {
        title: cleanPlan.title || 'Untitled App',
        summary: cleanPlan.summary || null,
        design_style: cleanPlan.designStyle || null,
        features: Array.isArray(cleanPlan.features) ? cleanPlan.features : [],
        phase_text: 'Creating your plan',
        updated_at: nowIso,
      }),
      upsertProjectSteps(
        normalizedSteps.map((s, idx) => ({
          id: makeStepRowId(projectId, idx),
          project_id: projectId,
          step_index: idx,
          title: s.title,
          goal: s.goal,
          files: s.files,
          status: idx === 0 ? 'active' : 'pending',
        }))
      ),
    ]);

    await runBuildStepsInBackground({
      projectId,
      apiKey,
      startIndex: 0,
      plan: cleanPlan,
      idea,
      framework,
      startingFiles: [],
      initialPreviewKey: 1,
      initialActiveFile: null,
      controller,
    });
  } catch (err) {
    if (isAbortError(err, controller.signal)) return;
    if (!(await isProjectStillBuilding(projectId))) return;

    const msg = err instanceof Error ? err.message : 'Failed to create app plan.';
    await patchProjectRow(projectId, {
      status: 'error',
      phase_text: 'Error',
      error_message: msg,
      failed_action: { type: 'planner', prompt: idea, framework },
      updated_at: new Date().toISOString(),
    });
  } finally {
    clearProjectController(projectId, controller);
  }
}

async function runFollowUpEditInBackground(options: {
  projectId: string;
  apiKey: string;
  userMessage: string;
  snapshot: ProjectHistoryRecord;
}): Promise<void> {
  const { projectId, apiKey, userMessage, snapshot } = options;
  const snap = snapshot.project;
  if (!snap.plan) return;

  const controller = new AbortController();
  registerProjectController(projectId, controller);

  try {
    await sleep(300, controller.signal);
    if (controller.signal.aborted) return;
    if (!(await isProjectStillBuilding(projectId))) return;

    await patchProjectRow(projectId, {
      phase_text: 'Updating files',
      updated_at: new Date().toISOString(),
    });

    const last6 = snap.messages.slice(-6).map((m) => ({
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

    const result = await callAIJsonServer<BuilderResponse>(
      apiKey,
      BUILDER_SYSTEM_PROMPT,
      instruction,
      0.45,
      isBuilderResponseValid,
      controller.signal
    );

    if (controller.signal.aborted) return;
    if (!(await isProjectStillBuilding(projectId))) return;

    const { merged } = mergeFiles(snap.files, result.files, snap.framework);
    const nextPreviewKey = snap.previewKey + 1;
    const nowIso = new Date().toISOString();

    await Promise.all([
      upsertProjectFiles(
        merged.map((f) => ({
          id: makeFileRowId(projectId, f.path),
          project_id: projectId,
          path: f.path,
          content: f.content,
          updated_at: nowIso,
        }))
      ),
      insertProjectMessage({
        id: makeId(),
        project_id: projectId,
        role: 'ai',
        text: result.explanation,
        created_at: nowIso,
      }),
      patchProjectRow(projectId, {
        phase_text: 'Refreshing preview',
        preview_key: nextPreviewKey,
        updated_at: nowIso,
      }),
    ]);

    await sleep(350, controller.signal);
    if (controller.signal.aborted) return;
    if (!(await isProjectStillBuilding(projectId))) return;

    await patchProjectRow(projectId, {
      status: 'ready',
      phase_text: 'Ready',
      error_message: null,
      failed_action: null,
      updated_at: new Date().toISOString(),
    });
  } catch (err) {
    if (isAbortError(err, controller.signal)) return;
    if (!(await isProjectStillBuilding(projectId))) return;

    const msg = err instanceof Error ? err.message : 'Failed to apply requested change.';
    await patchProjectRow(projectId, {
      status: 'error',
      phase_text: 'Error',
      error_message: msg,
      failed_action: { type: 'followup', userMessage },
      updated_at: new Date().toISOString(),
    });
  } finally {
    clearProjectController(projectId, controller);
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Request body must be an object.' }, { status: 400 });
  }

  const serverKey = process.env.OPENROUTER_API_KEY?.trim() || '';
  const headerKey = req.headers.get('x-openrouter-key')?.trim() || '';
  const apiKey = serverKey || headerKey;

  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          'OpenRouter API key is not configured on the server. Set OPENROUTER_API_KEY in environment variables or add an optional fallback key.',
      },
      { status: 400 }
    );
  }

  // Fallback proxy mode when Supabase env vars are not configured
  if (body.mode === 'proxy') {
    const systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt : '';
    const userContent = typeof body.userContent === 'string' ? body.userContent : '';
    const temperature =
      typeof body.temperature === 'number' && Number.isFinite(body.temperature)
        ? Math.max(0, Math.min(2, body.temperature))
        : 0.45;

    if (!systemPrompt || !userContent) {
      return NextResponse.json(
        { error: 'Missing systemPrompt or userContent for proxy request.' },
        { status: 400 }
      );
    }

    try {
      const content = await callAIServer(apiKey, systemPrompt, userContent, temperature, req.signal);
      return NextResponse.json({ content });
    } catch (err) {
      if (isAbortError(err, req.signal)) {
        return NextResponse.json({ error: 'Aborted' }, { status: 499 });
      }
      const message = err instanceof Error ? err.message : 'OpenRouter request failed.';
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase environment variables are not configured.', supabaseConfigured: false },
      { status: 503 }
    );
  }

  const buildType = body.type;
  if (buildType !== 'initial' && buildType !== 'edit' && buildType !== 'retry') {
    return NextResponse.json(
      { error: 'Invalid build type. Expected "initial", "edit", or "retry".' },
      { status: 400 }
    );
  }

  const requestedFramework: Framework = body.framework === 'react' ? 'react' : 'html';

  try {
    if (buildType === 'initial') {
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt || prompt.length > 20000) {
        return NextResponse.json(
          { error: 'Please provide a valid app idea prompt.' },
          { status: 400 }
        );
      }

      const projectId =
        body.projectId !== undefined
          ? isValidProjectId(body.projectId)
            ? body.projectId
            : null
          : makeId();

      if (!projectId) {
        return NextResponse.json({ error: 'Invalid projectId.' }, { status: 400 });
      }

      const appendUserBubble = body.appendUserBubble !== false;
      const nowIso = new Date().toISOString();
      const nowMs = Date.parse(nowIso);
      const userMessageId = makeId();

      await upsertProjectRow({
        id: projectId,
        title: 'Untitled App',
        framework: requestedFramework,
        prompt,
        summary: null,
        design_style: null,
        features: [],
        status: 'building',
        phase_text: 'Thinking',
        error_message: null,
        failed_action: null,
        preview_key: 1,
        active_file: null,
        pinned: false,
        pinned_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      });

      const initialMessages: ChatMessage[] = [];
      if (appendUserBubble) {
        await insertProjectMessage({
          id: userMessageId,
          project_id: projectId,
          role: 'user',
          text: prompt,
          created_at: nowIso,
        });
        initialMessages.push({ id: userMessageId, role: 'user', text: prompt });
      }

      const hydratedRecord = (await fetchProjectById(projectId)) ?? {
        id: projectId,
        title: 'Untitled App',
        framework: requestedFramework,
        prompt,
        createdAt: nowMs,
        updatedAt: nowMs,
        pinned: false,
        project: {
          prompt,
          framework: requestedFramework,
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
        },
      };

      after(async () => {
        await runInitialBuildInBackground({
          projectId,
          apiKey,
          idea: prompt,
          framework: requestedFramework,
        });
      });

      return NextResponse.json(
        {
          ok: true,
          projectId,
          project: hydratedRecord,
        },
        { status: 202 }
      );
    }

    // 'edit' or 'retry' requires a valid existing projectId
    if (!isValidProjectId(body.projectId)) {
      return NextResponse.json({ error: 'Invalid or missing projectId.' }, { status: 400 });
    }
    const projectId = body.projectId;
    const existing = await fetchProjectById(projectId);
    if (!existing) {
      return NextResponse.json({ error: 'Project not found.' }, { status: 404 });
    }

    if (buildType === 'retry') {
      const action = existing.project.failedAction;
      if (!action) {
        return NextResponse.json({ error: 'Nothing to retry on this project.' }, { status: 400 });
      }

      const nowIso = new Date().toISOString();
      await patchProjectRow(projectId, {
        status: 'building',
        phase_text: 'Thinking',
        error_message: null,
        failed_action: null,
        updated_at: nowIso,
      });

      const updatedRecord = await fetchProjectById(projectId);

      if (action.type === 'planner') {
        after(async () => {
          await runInitialBuildInBackground({
            projectId,
            apiKey,
            idea: action.prompt,
            framework: action.framework,
          });
        });
      } else if (action.type === 'buildStep' && existing.project.plan) {
        const plan = existing.project.plan;
        const startIndex = action.stepIndex;
        const startingFiles = existing.project.files;
        const initialPreviewKey = existing.project.previewKey;
        const initialActiveFile = existing.project.activeFile;

        after(async () => {
          const controller = new AbortController();
          registerProjectController(projectId, controller);
          try {
            await runBuildStepsInBackground({
              projectId,
              apiKey,
              startIndex,
              plan,
              idea: existing.prompt,
              framework: existing.framework,
              startingFiles,
              initialPreviewKey,
              initialActiveFile,
              controller,
            });
          } finally {
            clearProjectController(projectId, controller);
          }
        });
      } else if (action.type === 'followup' && updatedRecord) {
        after(async () => {
          await runFollowUpEditInBackground({
            projectId,
            apiKey,
            userMessage: action.userMessage,
            snapshot: updatedRecord,
          });
        });
      }

      return NextResponse.json(
        {
          ok: true,
          projectId,
          project: updatedRecord,
        },
        { status: 202 }
      );
    }

    // buildType === 'edit'
    if (!existing.project.plan) {
      return NextResponse.json(
        { error: 'Project does not have a build plan yet.' },
        { status: 400 }
      );
    }

    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt || prompt.length > 20000) {
      return NextResponse.json(
        { error: 'Please provide a valid change request.' },
        { status: 400 }
      );
    }

    const appendUserBubble = body.appendUserBubble !== false;
    const nowIso = new Date().toISOString();

    if (appendUserBubble) {
      await insertProjectMessage({
        id: makeId(),
        project_id: projectId,
        role: 'user',
        text: prompt,
        created_at: nowIso,
      });
    }

    await patchProjectRow(projectId, {
      status: 'building',
      phase_text: 'Thinking',
      error_message: null,
      failed_action: null,
      updated_at: nowIso,
    });

    const refreshed = (await fetchProjectById(projectId)) ?? existing;

    after(async () => {
      await runFollowUpEditInBackground({
        projectId,
        apiKey,
        userMessage: prompt,
        snapshot: refreshed,
      });
    });

    return NextResponse.json(
      {
        ok: true,
        projectId,
        project: refreshed,
      },
      { status: 202 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to start background build.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
