export const THREADS_VIDEO_PROCESSING = "threads_video_processing";

/** Continuation for one unpublished Threads video or video carousel. */
export interface ThreadsVideoProcessing {
  stage: "wait_child" | "wait_parent";
  childContainerIds: string[];
  parentContainerId?: string;
  processingDeadlineAt: number;
  nextCheckAt: number;
  status?: string;
}

export function getThreadsVideoProcessing(details: unknown): ThreadsVideoProcessing | undefined {
  if (!details || typeof details !== "object" || Array.isArray(details)) return;
  const state = details as Partial<ThreadsVideoProcessing> & { code?: unknown };
  const { stage, childContainerIds, parentContainerId, processingDeadlineAt, nextCheckAt, status } = state;
  const isId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
  if (
    state.code !== THREADS_VIDEO_PROCESSING ||
    (stage !== "wait_child" && stage !== "wait_parent") ||
    !Array.isArray(childContainerIds) ||
    childContainerIds.length > 20 ||
    !childContainerIds.every((id) => isId(id)) ||
    (stage === "wait_parent" ? !isId(parentContainerId) : childContainerIds.length === 0) ||
    typeof processingDeadlineAt !== "number" ||
    typeof nextCheckAt !== "number" ||
    !Number.isSafeInteger(processingDeadlineAt) ||
    !Number.isSafeInteger(nextCheckAt) ||
    nextCheckAt <= 0 ||
    nextCheckAt > processingDeadlineAt
  )
    return;
  return {
    stage,
    childContainerIds,
    parentContainerId,
    processingDeadlineAt,
    nextCheckAt,
    status: typeof status === "string" ? status : undefined,
  };
}
