import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import {
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleIcon,
  ListChecksIcon,
  PanelRightIcon,
  TerminalIcon,
  XCircleIcon,
} from "lucide-react";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { findLatestTaskList } from "../../session-logic";
import { useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { textDirection } from "~/textDirection";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

type ThreadTurnItem = ThreadStructure["turnItems"][number];
type CommandExecutionItem = Extract<ThreadTurnItem, { readonly type: "command_execution" }>;

const ROW_INTERACTION =
  "transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.985]";

const CHEVRON_TRANSITION = "transition-transform duration-150 ease-out";

function isActiveCommandStatus(status: CommandExecutionItem["status"]): boolean {
  return status === "running" || status === "waiting" || status === "pending";
}

function commandLabel(item: CommandExecutionItem): string {
  const description = item.description?.trim();
  if (description) return description;
  const firstLine = item.input.trim().split(/\r?\n/u, 1)[0]?.trim();
  return firstLine || item.input.trim() || item.id;
}

function commandDurationLabel(item: CommandExecutionItem, nowMs?: number): string | null {
  if (!item.startedAt) return null;
  const endMs =
    isActiveCommandStatus(item.status) && nowMs !== undefined
      ? nowMs
      : item.updatedAt
        ? DateTime.toEpochMillis(item.updatedAt)
        : null;
  if (endMs === null) return null;
  const ms = Math.max(0, endMs - DateTime.toEpochMillis(item.startedAt));
  return formatDuration(ms);
}

function useLiveNowMs(active: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 1s interval timer for live running command elapsed duration
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [active]);
  return nowMs;
}

export function ThreadDetailsBackgroundTasks({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const threadRef = scopeThreadRef(environmentId, threadId);
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const shell = useQuietThreadShell(threadRef);
  const [showCompleted, setShowCompleted] = useState(false);
  const [showTasks, setShowTasks] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const taskList = findLatestTaskList(projection);
  const hasPlanSteps = taskList !== null && taskList.steps.length > 0;

  const turnItems = projection?.turnItems ?? [];
  const commandItems = turnItems.filter(
    (item): item is CommandExecutionItem => item.type === "command_execution",
  );
  const runningCommands = commandItems.filter((item) => isActiveCommandStatus(item.status));
  const finishedCommands = commandItems
    .filter((item) => !isActiveCommandStatus(item.status))
    .toReversed();

  const runningNativeIds = new Set(
    runningCommands.map((item) => item.nativeItemRef?.nativeId || item.id),
  );
  const pendingNonSubagentTasks = (shell?.pendingBackgroundTasks ?? []).filter(
    (task) => task.kind !== "subagent" && !runningNativeIds.has(task.nativeItemId ?? task.taskId),
  );

  const runningCount = runningCommands.length + pendingNonSubagentTasks.length;
  const liveNowMs = useLiveNowMs(runningCommands.length > 0);
  const hasCommands = runningCount > 0 || finishedCommands.length > 0;

  if (!hasCommands && !hasPlanSteps) {
    return null;
  }

  const doneCount = hasPlanSteps
    ? taskList.steps.filter((step) => step.status === "completed").length
    : 0;

  const openPanel = () => {
    useRightPanelStore.getState().open(threadRef, "subagents");
  };

  return (
    <>
      {hasPlanSteps ? (
        <ThreadDetailsSection
          headingId="thread-details-live-tasks-heading"
          title={gt`Tasks`}
          actions={
            <div className="flex items-center gap-1">
              <span className="tabular-nums text-2xs text-muted-foreground/80">
                {doneCount}/{taskList.steps.length}
              </span>
              <Button
                variant="ghost-muted"
                size="micro"
                aria-expanded={showTasks}
                aria-label={gt`Tasks`}
                onClick={() => setShowTasks((value) => !value)}
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn("size-3.5", CHEVRON_TRANSITION, showTasks && "rotate-90")}
                />
              </Button>
            </div>
          }
        >
          {showTasks ? (
            <ul
              data-testid="thread-details-live-tasks"
              className="flex max-h-56 flex-col gap-1 overflow-y-auto px-2.5 pb-1.5 text-xs"
            >
              {taskList.steps.map((step) => (
                <li key={step.id} className="flex min-w-0 items-start gap-2 py-0.5">
                  <span
                    aria-hidden
                    className={cn(
                      "flex h-4 shrink-0 items-center [&>svg]:size-3.5",
                      step.status === "completed"
                        ? "text-muted-foreground/60"
                        : step.status === "running"
                          ? "text-foreground"
                          : "text-muted-foreground/40",
                    )}
                  >
                    {step.status === "completed" ? (
                      <CheckCircle2Icon />
                    ) : step.status === "running" ? (
                      <Spinner size="xs" />
                    ) : (
                      <CircleIcon />
                    )}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 leading-4",
                      step.status === "completed"
                        ? "text-muted-foreground/70"
                        : step.status === "running"
                          ? "font-medium text-foreground"
                          : "text-foreground/85",
                    )}
                    dir={textDirection(step.text)}
                  >
                    {step.text}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <button
              type="button"
              onClick={() => setShowTasks(true)}
              className={cn(
                "mx-1.5 mb-1 flex items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground",
                ROW_INTERACTION,
              )}
            >
              <ListChecksIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/75" />
              <span className="min-w-0 flex-1 truncate">
                {taskList.steps.find((step) => step.status === "running")?.text ??
                  taskList.steps.find((step) => step.status === "pending")?.text ??
                  gt`Completed`}
              </span>
            </button>
          )}
        </ThreadDetailsSection>
      ) : null}

      {hasCommands ? (
        <ThreadDetailsSection
          headingId="thread-details-commands-heading"
          title={gt`Commands`}
          actions={
            <Button
              variant="ghost-muted"
              size="micro"
              aria-label={gt`Show subagents`}
              onClick={openPanel}
            >
              <PanelRightIcon aria-hidden className="size-3.5" />
            </Button>
          }
        >
          <div
            data-testid="thread-details-background-tasks"
            className="flex flex-col gap-0.5 px-1.5 pb-1"
          >
            {runningCommands.map((item) => {
              const label = commandLabel(item);
              const duration = commandDurationLabel(item, liveNowMs);
              const expanded = expandedId === item.id;
              return (
                <div key={item.id} className="overflow-hidden rounded-md">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpandedId(expanded ? null : item.id)}
                    className={cn(
                      "flex w-full min-w-0 items-center gap-2 rounded-md bg-accent/35 px-2 py-1 text-left text-xs hover:bg-accent/60",
                      ROW_INTERACTION,
                    )}
                  >
                    <Spinner size="xs" />
                    <span
                      className="min-w-0 flex-1 truncate font-medium text-foreground"
                      dir={textDirection(label)}
                    >
                      {label}
                    </span>
                    {duration ? (
                      <span className="shrink-0 tabular-nums text-2xs text-muted-foreground">
                        {duration}
                      </span>
                    ) : null}
                    <ChevronRightIcon
                      aria-hidden
                      className={cn(
                        "size-3 shrink-0 text-muted-foreground/60",
                        CHEVRON_TRANSITION,
                        expanded && "rotate-90",
                      )}
                    />
                  </button>
                  {expanded ? (
                    <div className="mt-0.5 rounded-md bg-muted/30 px-2 py-1.5 font-mono text-2xs text-muted-foreground">
                      <div className="break-all text-foreground/80">$ {item.input}</div>
                      {item.output?.trim() ? (
                        <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words text-muted-foreground/90">
                          {item.output.trim()}
                        </pre>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}

            {pendingNonSubagentTasks.map((task) => {
              const label = task.description?.trim() || task.taskId;
              return (
                <div
                  key={task.taskId}
                  className="flex min-w-0 items-center gap-2 rounded-md bg-accent/35 px-2 py-1 text-xs"
                >
                  <Spinner size="xs" />
                  <span
                    className="min-w-0 flex-1 truncate font-medium text-foreground"
                    dir={textDirection(label)}
                  >
                    {label}
                  </span>
                </div>
              );
            })}

            {finishedCommands.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                <button
                  type="button"
                  aria-expanded={showCompleted}
                  onClick={() => setShowCompleted((value) => !value)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground",
                    ROW_INTERACTION,
                  )}
                >
                  <TerminalIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground/75"
                  />
                  <span className="min-w-0 flex-1 truncate">{gt`Completed`}</span>
                  <span className="tabular-nums text-2xs text-muted-foreground/80">
                    {finishedCommands.length}
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-3 shrink-0 text-muted-foreground/60",
                      CHEVRON_TRANSITION,
                      showCompleted && "rotate-90",
                    )}
                  />
                </button>
                {showCompleted ? (
                  <ul className="flex max-h-48 flex-col gap-0.5 overflow-y-auto pl-1">
                    {finishedCommands.slice(0, 12).map((item) => {
                      const label = commandLabel(item);
                      const duration = commandDurationLabel(item);
                      const failed =
                        item.status === "failed" ||
                        item.outputIndicatesFailure === true ||
                        (item.exitCode !== undefined && item.exitCode !== 0);
                      const expanded = expandedId === item.id;
                      return (
                        <li key={item.id} className="overflow-hidden rounded-md">
                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() => setExpandedId(expanded ? null : item.id)}
                            className={cn(
                              "flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs hover:bg-accent/45",
                              ROW_INTERACTION,
                            )}
                          >
                            {failed ? (
                              <XCircleIcon
                                aria-hidden
                                className="size-3 shrink-0 text-destructive"
                              />
                            ) : (
                              <ChevronRightIcon
                                aria-hidden
                                className={cn(
                                  "size-3 shrink-0 text-muted-foreground/55",
                                  CHEVRON_TRANSITION,
                                  expanded && "rotate-90",
                                )}
                              />
                            )}
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate",
                                failed ? "text-destructive" : "text-foreground/85",
                              )}
                              dir={textDirection(label)}
                            >
                              {label}
                            </span>
                            {duration ? (
                              <span className="shrink-0 tabular-nums text-2xs text-muted-foreground/75">
                                {duration}
                              </span>
                            ) : null}
                          </button>
                          {expanded ? (
                            <div className="mx-1 mb-1 rounded-md bg-muted/30 px-2 py-1.5 font-mono text-2xs text-muted-foreground">
                              <div className="break-all text-foreground/80">$ {item.input}</div>
                              {item.output?.trim() ? (
                                <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words text-muted-foreground/90">
                                  {item.output.trim()}
                                </pre>
                              ) : null}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        </ThreadDetailsSection>
      ) : null}
    </>
  );
}
