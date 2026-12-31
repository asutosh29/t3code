import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import type { ProviderUserInputAnswers } from "@t3tools/contracts/providerPolicy";
import type { AcpAdapterSubagentUpdate } from "@t3tools/provider-acp/server/adapter";
import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { AcpRegistrySettings } from "../settings.ts";
import { prefersHttpMcpTransport } from "./mcpTransport.ts";

const COMMAND_CODE_OPTION_ID = /^option_\d+$/;
const QUESTION_LABEL_LIMIT = 512;
const QUESTION_TEXT_LIMIT = 8_000;
const TASK_CREATED_ID_PATTERN = /^Task #([^\s]+) created:/m;

const decodeQuestionRawInput = Schema.decodeUnknownOption(
  Schema.Struct({
    question: Schema.String,
    options: Schema.Array(Schema.String),
  }),
);

const decodeSingleAnswer = Schema.decodeUnknownOption(
  Schema.Union([Schema.String, Schema.Array(Schema.String)]),
);

const decodeAgentInput = Schema.decodeUnknownOption(
  Schema.Struct({
    prompt: Schema.String,
    description: Schema.optionalKey(Schema.String),
    subagent_type: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String),
  }),
);

const decodeTodoItem = Schema.Struct({
  content: Schema.String,
  status: Schema.Literals(["pending", "in_progress", "completed"]),
});

const decodeTodoItems = Schema.decodeUnknownOption(Schema.Array(decodeTodoItem));

const decodeTodoWriteInput = Schema.decodeUnknownOption(
  Schema.Struct({
    todos: Schema.Union([Schema.Array(decodeTodoItem), Schema.String]),
  }),
);

const decodeTaskCreateInput = Schema.decodeUnknownOption(
  Schema.Struct({
    subject: Schema.String,
  }),
);

const decodeTaskUpdateInput = Schema.decodeUnknownOption(
  Schema.Struct({
    taskId: Schema.String,
    status: Schema.optionalKey(Schema.Literals(["pending", "in_progress", "completed", "deleted"])),
    subject: Schema.optionalKey(Schema.String),
  }),
);

type PlanStatus = "pending" | "in_progress" | "completed";
type TaskToolKind = "todo_write" | "task_create" | "task_update";

interface PlanEntry {
  readonly content: string;
  readonly priority: "high" | "medium" | "low";
  readonly status: PlanStatus;
}

interface TrackedTask {
  id: string;
  content: string;
  status: PlanStatus;
}

function boundText(text: string, limit: number): string {
  return text.length <= limit
    ? text
    : `${text.slice(0, limit - 3).replace(/[\uD800-\uDBFF]$/u, "")}...`;
}

function splitOptionLabelAndDescription(
  optionName: string,
  rawLabel: string | undefined,
  optionId: string,
): { readonly label: string; readonly description: string } {
  const trimmedName = optionName.trim();
  const label = boundText(rawLabel?.trim() || trimmedName || optionId, QUESTION_LABEL_LIMIT);
  const prefix = `${label}: `;
  const description =
    trimmedName.startsWith(prefix) && trimmedName.length > prefix.length
      ? boundText(trimmedName.slice(prefix.length).trim(), QUESTION_LABEL_LIMIT)
      : label;
  return { label, description };
}

function extractHeader(title: string | null | undefined, question: string): string {
  const trimmedTitle = title?.trim();
  const suffix = `: ${question}`;
  if (trimmedTitle && trimmedTitle.endsWith(suffix) && trimmedTitle.length > suffix.length) {
    return (
      boundText(trimmedTitle.slice(0, trimmedTitle.length - suffix.length).trim(), 64) || "Question"
    );
  }
  return "Question";
}

function extractContentBlocksText(content: unknown): string | null {
  if (!Array.isArray(content)) {
    return null;
  }
  const chunks: Array<string> = [];
  for (const item of content) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (record.type === "content") {
      const inner = record.content as Record<string, unknown> | undefined;
      if (
        inner?.type === "text" &&
        typeof inner.text === "string" &&
        inner.text.trim().length > 0
      ) {
        chunks.push(inner.text.trim());
      }
    } else if (
      record.type === "text" &&
      typeof record.text === "string" &&
      record.text.trim().length > 0
    ) {
      chunks.push(record.text.trim());
    }
  }
  return chunks.length > 0 ? chunks.join("\n\n") : null;
}

function extractToolTextResult(tool: AcpToolCallState): string | null {
  if (typeof tool.data.rawOutput === "string" && tool.data.rawOutput.trim().length > 0) {
    return tool.data.rawOutput.trim();
  }
  return extractContentBlocksText(tool.data.content);
}

function isCommandCodeAgentTool(tool: AcpToolCallState): boolean {
  const name = typeof tool.data.name === "string" ? tool.data.name.trim().toLowerCase() : undefined;
  const title = tool.title?.trim().toLowerCase();
  return name === "agent" || title === "agent";
}

function detectTaskToolKind(title: string | null | undefined): TaskToolKind | undefined {
  const normalized = title?.trim().toLowerCase();
  if (normalized === "todo_write" || normalized === "task_create" || normalized === "task_update") {
    return normalized;
  }
  return undefined;
}

function parseTodoEntries(rawInput: unknown): ReadonlyArray<PlanEntry> | undefined {
  const decoded = decodeTodoWriteInput(rawInput);
  if (Option.isNone(decoded)) {
    return undefined;
  }
  let rawTodos: unknown = decoded.value.todos;
  if (typeof rawTodos === "string") {
    try {
      rawTodos = JSON.parse(rawTodos);
    } catch {
      return undefined;
    }
  }
  const items = decodeTodoItems(rawTodos);
  if (Option.isNone(items)) {
    return undefined;
  }
  return items.value
    .map((item) => ({
      content: item.content.trim(),
      priority: "medium" as const,
      status: item.status,
    }))
    .filter((entry) => entry.content.length > 0);
}

/**
 * Matches local or registry Command Code configurations, including the `cmd acp` binary
 * on POSIX systems without matching Windows `cmd.exe`.
 */
export function isCommandCodeSettings(settings: AcpRegistrySettings): boolean {
  if (settings.source !== "local") {
    return settings.agentId === "command-code";
  }
  if (prefersHttpMcpTransport(settings)) {
    return true;
  }
  const executable = settings.commandPath.split(/[\\/]/u).pop() ?? "";
  return executable === "cmd" && settings.commandArgs.includes("acp");
}

/**
 * Command Code sends `ask_user_question` over ACP as a `session/request_permission`
 * with `kind: "other"`, `rawInput: { question, options }`, and `option_0..N` option IDs.
 */
export function extractCommandCodePermissionQuestion(
  request: EffectAcpSchema.RequestPermissionRequest,
):
  | {
      readonly question: OrchestrationV2UserInputQuestion;
      readonly respond: (
        answers: ProviderUserInputAnswers,
      ) => EffectAcpSchema.RequestPermissionResponse | undefined;
    }
  | undefined {
  if (request.toolCall.kind !== "other" || request.options.length === 0) {
    return undefined;
  }
  const rawInput = decodeQuestionRawInput(request.toolCall.rawInput);
  if (Option.isNone(rawInput)) {
    return undefined;
  }
  const questionText = rawInput.value.question.trim();
  if (!questionText || rawInput.value.options.length !== request.options.length) {
    return undefined;
  }
  const seenIds = new Set<string>();
  for (const option of request.options) {
    if (!COMMAND_CODE_OPTION_ID.test(option.optionId) || seenIds.has(option.optionId)) {
      return undefined;
    }
    seenIds.add(option.optionId);
  }

  const options = request.options.map((option, index) => {
    const { label, description } = splitOptionLabelAndDescription(
      option.name,
      rawInput.value.options[index],
      option.optionId,
    );
    return {
      value: option.optionId,
      label,
      description,
    };
  });

  const question: OrchestrationV2UserInputQuestion = {
    id: request.toolCall.toolCallId,
    header: extractHeader(request.toolCall.title, questionText),
    question: boundText(questionText, QUESTION_TEXT_LIMIT),
    multiSelect: false,
    allowCustomAnswer: false,
    options,
  };

  return {
    question,
    respond: (answers) => {
      const decoded = Option.getOrUndefined(
        decodeSingleAnswer(answers[request.toolCall.toolCallId]),
      );
      const selected = typeof decoded === "string" ? decoded : decoded?.[0];
      if (selected === undefined) {
        return undefined;
      }
      const exact = request.options.find((option) => option.optionId === selected);
      if (exact) {
        return { outcome: { outcome: "selected", optionId: exact.optionId } };
      }
      const matchingByLabel = options.filter((option) => option.label === selected);
      if (matchingByLabel.length === 1 && matchingByLabel[0]) {
        return { outcome: { outcome: "selected", optionId: matchingByLabel[0].value } };
      }
      const matchingByName = request.options.filter((option) => option.name.trim() === selected);
      if (matchingByName.length === 1 && matchingByName[0]) {
        return { outcome: { outcome: "selected", optionId: matchingByName[0].optionId } };
      }
      return undefined;
    },
  };
}

export function isCommandCodeProvisionalSubagentTool(tool: AcpToolCallState): boolean {
  return (
    isCommandCodeAgentTool(tool) &&
    tool.status !== "failed" &&
    tool.status !== "completed" &&
    Option.isNone(decodeAgentInput(tool.data.rawInput))
  );
}

export function extractCommandCodeSubagentUpdate(
  tool: AcpToolCallState,
): AcpAdapterSubagentUpdate | undefined {
  if (!isCommandCodeAgentTool(tool)) {
    return undefined;
  }
  const input = decodeAgentInput(tool.data.rawInput);
  if (Option.isNone(input)) {
    return undefined;
  }
  const title =
    input.value.description?.trim() ||
    (input.value.subagent_type ? `${input.value.subagent_type} agent` : null);
  return {
    nativeTaskId: tool.toolCallId,
    childSessionId: null,
    prompt: input.value.prompt,
    title,
    model: input.value.model ?? null,
    status:
      tool.status === "failed" ? "failed" : tool.status === "completed" ? "completed" : "running",
    result:
      tool.status === "completed" || tool.status === "failed" ? extractToolTextResult(tool) : null,
  };
}

/**
 * Synthesizes ACP `plan` updates from Command Code's `todo_write`, `task_create`,
 * and `task_update` tool calls so T3 renders its native live checklist instead of
 * raw tool rows.
 */
export function makeCommandCodeSessionUpdateNormalizer(): (
  notification: EffectAcpSchema.SessionNotification,
) => EffectAcpSchema.SessionNotification {
  const toolKinds = new Map<string, TaskToolKind>();
  const tasksBySession = new Map<string, Array<TrackedTask>>();
  const taskByCallKey = new Map<string, TrackedTask>();

  const getTasks = (sessionId: string): Array<TrackedTask> => {
    let tasks = tasksBySession.get(sessionId);
    if (!tasks) {
      tasks = [];
      tasksBySession.set(sessionId, tasks);
    }
    return tasks;
  };

  const toPlanNotification = (
    notification: EffectAcpSchema.SessionNotification,
    entries: ReadonlyArray<PlanEntry>,
  ): EffectAcpSchema.SessionNotification => ({
    ...notification,
    update: {
      sessionUpdate: "plan",
      entries: [...entries],
    },
  });

  return (notification) => {
    const update = notification.update;
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
      return notification;
    }

    const callKey = `${notification.sessionId}\u0000${update.toolCallId}`;
    const detected = detectTaskToolKind(update.title);
    if (detected !== undefined) {
      toolKinds.set(callKey, detected);
    }
    const kind = toolKinds.get(callKey);
    if (kind === undefined) {
      return notification;
    }
    const finished = update.status === "completed" || update.status === "failed";
    if (finished) {
      toolKinds.delete(callKey);
    }

    if (kind === "todo_write") {
      const entries = parseTodoEntries(update.rawInput);
      if (entries !== undefined) {
        tasksBySession.set(
          notification.sessionId,
          entries.map((entry, index) => ({
            id: String(index + 1),
            content: entry.content,
            status: entry.status,
          })),
        );
        return toPlanNotification(notification, entries);
      }
      const existing = getTasks(notification.sessionId);
      return existing.length > 0
        ? toPlanNotification(
            notification,
            existing.map((task) => ({
              content: task.content,
              priority: "medium" as const,
              status: task.status,
            })),
          )
        : notification;
    }

    if (kind === "task_create") {
      const tasks = getTasks(notification.sessionId);
      let tracked = taskByCallKey.get(callKey);
      const input = decodeTaskCreateInput(update.rawInput);
      if (!tracked && Option.isSome(input)) {
        const subject = input.value.subject.trim();
        if (subject.length > 0) {
          // Start a fresh checklist when a new task_create batch begins after all prior tasks completed.
          if (tasks.length > 0 && tasks.every((task) => task.status === "completed")) {
            tasks.length = 0;
          }
          tracked = {
            id: String(tasks.length + 1),
            content: subject,
            status: "pending",
          };
          tasks.push(tracked);
          taskByCallKey.set(callKey, tracked);
        }
      }
      const outputText = extractContentBlocksText(update.content);
      const createdId = outputText ? TASK_CREATED_ID_PATTERN.exec(outputText)?.[1] : undefined;
      if (tracked && createdId) {
        const existingIndex = tasks.findIndex((task) => task !== tracked && task.id === createdId);
        if (existingIndex >= 0) {
          const trackedIndex = tasks.indexOf(tracked);
          if (trackedIndex >= 0) tasks.splice(trackedIndex, 1);
          tasks[existingIndex]!.content = tracked.content;
          tracked = tasks[existingIndex]!;
        } else {
          tracked.id = createdId;
        }
      }
      if (finished) {
        taskByCallKey.delete(callKey);
      }
      return tasks.length > 0
        ? toPlanNotification(
            notification,
            tasks.map((task) => ({
              content: task.content,
              priority: "medium" as const,
              status: task.status,
            })),
          )
        : notification;
    }

    // task_update
    const tasks = getTasks(notification.sessionId);
    const input = decodeTaskUpdateInput(update.rawInput);
    if (Option.isSome(input)) {
      const normalizedId = input.value.taskId.replace(/^#/, "").trim();
      const index = tasks.findIndex((task) => task.id === normalizedId);
      if (index >= 0) {
        const task = tasks[index]!;
        if (input.value.status === "deleted") {
          tasks.splice(index, 1);
        } else {
          if (input.value.status !== undefined) {
            task.status = input.value.status;
          }
          const nextSubject = input.value.subject?.trim();
          if (nextSubject) {
            task.content = nextSubject;
          }
        }
      }
    }
    return toPlanNotification(
      notification,
      tasks.map((task) => ({
        content: task.content,
        priority: "medium" as const,
        status: task.status,
      })),
    );
  };
}
