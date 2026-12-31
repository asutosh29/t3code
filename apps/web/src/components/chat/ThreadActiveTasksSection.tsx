import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import {
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleIcon,
  ListChecksIcon,
  TerminalIcon,
  XCircleIcon,
} from "lucide-react";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import type { TaskListPlan } from "../../session-logic";
import { textDirection } from "~/textDirection";
import { Spinner } from "../ui/spinner";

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

export function ThreadActiveTasksSection({
  taskList,
  pendingBackgroundTasks,
  turnItems,
  includeSubagentTasks = false,
}: {
  readonly taskList: TaskListPlan | null;
  readonly pendingBackgroundTasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly includeSubagentTasks?: boolean;
}) {
  const gt = useGT();
  const [finishedOpen, setFinishedOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(true);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());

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
  const visibleBackgroundTasks = (
    includeSubagentTasks
      ? pendingBackgroundTasks
      : pendingBackgroundTasks.filter((task) => task.kind !== "subagent")
  ).filter((task) => !runningNativeIds.has(task.nativeItemId ?? task.taskId));

  const runningCount = runningCommands.length + visibleBackgroundTasks.length;
  const liveNowMs = useLiveNowMs(runningCommands.length > 0);
  const hasPlanSteps = taskList !== null && taskList.steps.length > 0;

  if (runningCount === 0 && finishedCommands.length === 0 && !hasPlanSteps) {
    return null;
  }

  const doneCount = hasPlanSteps
    ? taskList.steps.filter((step) => step.status === "completed").length
    : 0;

  const toggleExpanded = (id: string) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div
      data-testid="thread-active-tasks-section"
      className="flex flex-col gap-1 border-b border-border/50 px-1.5 py-2"
    >
      {runningCount > 0 ? (
        <section className="flex flex-col gap-0.5">
          <header className="flex items-center justify-between px-2 py-1 text-2xs font-medium tracking-wide text-muted-foreground">
            <span>{gt`Running`}</span>
            <span className="tabular-nums text-foreground/70">{runningCount}</span>
          </header>
          <ul className="flex flex-col gap-0.5 text-xs">
            {runningCommands.map((item) => {
              const label = commandLabel(item);
              const duration = commandDurationLabel(item, liveNowMs);
              const expanded = expandedIds.has(item.id);
              return (
                <li key={item.id} className="overflow-hidden rounded-md">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => toggleExpanded(item.id)}
                    className={cn(
                      "flex w-full min-w-0 items-center gap-2 rounded-md bg-accent/35 px-2 py-1.5 text-left hover:bg-accent/60",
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
                      <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                        {duration}
                      </span>
                    ) : null}
                    <ChevronRightIcon
                      aria-hidden
                      className={cn(
                        "size-3.5 shrink-0 text-muted-foreground/60",
                        CHEVRON_TRANSITION,
                        expanded && "rotate-90",
                      )}
                    />
                  </button>
                  {expanded ? (
                    <div className="mt-0.5 rounded-md bg-muted/30 px-2.5 py-2 font-mono text-2xs text-muted-foreground">
                      <div className="break-all text-foreground/80">$ {item.input}</div>
                      {item.output?.trim() ? (
                        <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words text-muted-foreground/90">
                          {item.output.trim()}
                        </pre>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
            {visibleBackgroundTasks.map((task) => {
              const label = task.description?.trim() || task.taskId;
              return (
                <li
                  key={task.taskId}
                  className="flex min-w-0 items-center gap-2 rounded-md bg-accent/35 px-2 py-1.5"
                >
                  <Spinner size="xs" />
                  <span
                    className="min-w-0 flex-1 truncate font-medium text-foreground"
                    dir={textDirection(label)}
                  >
                    {label}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {finishedCommands.length > 0 ? (
        <section className="flex flex-col gap-0.5">
          <button
            type="button"
            aria-expanded={finishedOpen}
            onClick={() => setFinishedOpen((value) => !value)}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground",
              ROW_INTERACTION,
            )}
          >
            <TerminalIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/75" />
            <span className="min-w-0 flex-1 truncate font-medium">{gt`Completed`}</span>
            <span className="tabular-nums text-2xs text-muted-foreground/80">
              {finishedCommands.length}
            </span>
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground/60",
                CHEVRON_TRANSITION,
                finishedOpen && "rotate-90",
              )}
            />
          </button>
          {finishedOpen ? (
            <ul className="flex max-h-56 flex-col gap-0.5 overflow-y-auto pl-1 text-xs">
              {finishedCommands.map((item) => {
                const label = commandLabel(item);
                const duration = commandDurationLabel(item);
                const failed =
                  item.status === "failed" ||
                  item.outputIndicatesFailure === true ||
                  (item.exitCode !== undefined && item.exitCode !== 0);
                const expanded = expandedIds.has(item.id);
                return (
                  <li key={item.id} className="overflow-hidden rounded-md">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => toggleExpanded(item.id)}
                      className={cn(
                        "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent/45",
                        ROW_INTERACTION,
                      )}
                    >
                      {failed ? (
                        <XCircleIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
                      ) : (
                        <TerminalIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground/55"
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
                        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground/75">
                          {duration}
                        </span>
                      ) : null}
                      <ChevronRightIcon
                        aria-hidden
                        className={cn(
                          "size-3 shrink-0 text-muted-foreground/50",
                          CHEVRON_TRANSITION,
                          expanded && "rotate-90",
                        )}
                      />
                    </button>
                    {expanded ? (
                      <div className="mx-1 mb-1 rounded-md bg-muted/30 px-2.5 py-2 font-mono text-2xs text-muted-foreground">
                        <div className="break-all text-foreground/80">$ {item.input}</div>
                        {item.output?.trim() ? (
                          <pre className="mt-1.5 max-h-44 overflow-auto whitespace-pre-wrap break-words text-muted-foreground/90">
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
        </section>
      ) : null}

      {hasPlanSteps ? (
        <section className="flex flex-col gap-0.5">
          <button
            type="button"
            aria-expanded={tasksOpen}
            onClick={() => setTasksOpen((value) => !value)}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground",
              ROW_INTERACTION,
            )}
          >
            <ListChecksIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/75" />
            <span className="min-w-0 flex-1 truncate font-medium">{gt`Tasks`}</span>
            <span className="tabular-nums text-2xs text-muted-foreground/80">
              {doneCount}/{taskList.steps.length}
            </span>
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground/60",
                CHEVRON_TRANSITION,
                tasksOpen && "rotate-90",
              )}
            />
          </button>
          {tasksOpen ? (
            <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-lg border border-border/50 bg-muted/15 px-2.5 py-2 text-xs">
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
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
