/**
 * The one place a fire-and-forget task (a menu command, a drop, a toolbar
 * button, a notifier callback) is launched. A bare `void promise` turned every
 * snapshot I/O failure, rolled-back DB transaction or unwritable export path
 * into an unhandled rejection: no message for the user, no panel refresh.
 */

export interface SafeRunOptions {
  /** Shown to the user as "<what> failed: <reason>". */
  readonly what: string;
  /** Runs after the task, whether it succeeded or failed (e.g. a panel refresh). */
  readonly after?: () => void;
  /** Whether to tell the user. Background tasks log only. Default true. */
  readonly notify?: boolean;
}

/** Human-readable reason for an unknown thrown value. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.length > 0) {
    return error;
  }
  return "unknown error";
}

/** Log, and optionally notify, a failure. Never throws. */
export function reportFailure(what: string, error: unknown, notify = true): void {
  try {
    Zotero.logError(error instanceof Error ? error : new Error(errorMessage(error)));
  } catch {
    // Logging itself failed; nothing more we can do.
  }
  if (!notify) {
    return;
  }
  try {
    ztoolkit.notify(
      "Annotation Compositor",
      `${what} failed: ${errorMessage(error)}`,
      false,
    );
  } catch {
    // No toolkit (e.g. mid-shutdown); the log entry above stands.
  }
}

/**
 * Run `task` without awaiting it, catching and reporting any failure. Returns
 * the settled promise so tests (and callers that do want to wait) can await it;
 * it never rejects.
 */
export function safeRun(
  task: () => Promise<unknown> | unknown,
  options: SafeRunOptions,
): Promise<void> {
  const run = async (): Promise<void> => {
    try {
      await task();
    } catch (error) {
      reportFailure(options.what, error, options.notify ?? true);
    } finally {
      if (options.after !== undefined) {
        try {
          options.after();
        } catch (error) {
          reportFailure(options.what, error, false);
        }
      }
    }
  };
  return run();
}
