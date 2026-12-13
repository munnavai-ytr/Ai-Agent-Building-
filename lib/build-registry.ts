const globalForBuilds = globalThis as typeof globalThis & {
  __aiBuilderAbortControllers?: Map<string, AbortController>;
};

function getRegistry(): Map<string, AbortController> {
  if (!globalForBuilds.__aiBuilderAbortControllers) {
    globalForBuilds.__aiBuilderAbortControllers = new Map<string, AbortController>();
  }
  return globalForBuilds.__aiBuilderAbortControllers;
}

export function registerProjectController(projectId: string, controller: AbortController): void {
  const registry = getRegistry();
  const prev = registry.get(projectId);
  if (prev && prev !== controller) {
    try {
      prev.abort();
    } catch {
      // noop
    }
  }
  registry.set(projectId, controller);
}

export function abortProjectBuild(projectId: string): void {
  const registry = getRegistry();
  const controller = registry.get(projectId);
  if (controller) {
    try {
      controller.abort();
    } catch {
      // noop
    }
    registry.delete(projectId);
  }
}

export function clearProjectController(projectId: string, controller: AbortController): void {
  const registry = getRegistry();
  if (registry.get(projectId) === controller) {
    registry.delete(projectId);
  }
}
