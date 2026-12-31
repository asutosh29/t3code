import { describe, expect, it } from "@effect/vitest";
import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as Schema from "effect/Schema";

import { AcpRegistrySettings } from "../settings.ts";
import {
  extractCommandCodePermissionQuestion,
  extractCommandCodeSubagentUpdate,
  isCommandCodeProvisionalSubagentTool,
  isCommandCodeSettings,
  makeCommandCodeSessionUpdateNormalizer,
} from "./commandCodeAcp.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);

function localSettings(commandPath: string, commandArgs: Array<string> = []): AcpRegistrySettings {
  return decodeSettings({
    source: "local",
    commandPath,
    commandArgs,
  });
}

describe("isCommandCodeSettings", () => {
  it("matches Command Code binaries and cmd acp", () => {
    expect(isCommandCodeSettings(localSettings("/home/user/.bun/bin/cmd", ["acp"]))).toBe(true);
    expect(isCommandCodeSettings(localSettings("/usr/local/bin/command-code", ["acp"]))).toBe(true);
    expect(isCommandCodeSettings(localSettings("/usr/local/bin/cmdc", ["acp"]))).toBe(true);
    expect(
      isCommandCodeSettings(
        localSettings("/usr/bin/node", ["/opt/command-code/dist/cli.mjs", "acp"]),
      ),
    ).toBe(true);
  });

  it("does not match Windows cmd.exe or unrelated local agents", () => {
    expect(
      isCommandCodeSettings(localSettings("C:\\Windows\\System32\\cmd.exe", ["/c", "foo"])),
    ).toBe(false);
    expect(isCommandCodeSettings(localSettings("/usr/local/bin/cmd"))).toBe(false);
    expect(isCommandCodeSettings(localSettings("/usr/local/bin/claude-agent-acp"))).toBe(false);
  });
});

describe("extractCommandCodePermissionQuestion", () => {
  const questionRequest: EffectAcpSchema.RequestPermissionRequest = {
    sessionId: "sess-1",
    toolCall: {
      toolCallId: "call_q1",
      title: "Database: Which database do you prefer?",
      kind: "other",
      status: "pending",
      rawInput: {
        question: "Which database do you prefer?",
        options: ["Postgres", "SQLite", "DuckDB"],
      },
    },
    options: [
      { optionId: "option_0", name: "Postgres: Full-featured relational DB", kind: "allow_once" },
      { optionId: "option_1", name: "SQLite: File-based embedded DB", kind: "allow_once" },
      { optionId: "option_2", name: "DuckDB", kind: "allow_once" },
    ],
  };

  it("extracts header, question, option labels/descriptions and maps selected answers", () => {
    const extracted = extractCommandCodePermissionQuestion(questionRequest);
    expect(extracted).toBeDefined();
    expect(extracted?.question).toEqual({
      id: "call_q1",
      header: "Database",
      question: "Which database do you prefer?",
      multiSelect: false,
      allowCustomAnswer: false,
      options: [
        { value: "option_0", label: "Postgres", description: "Full-featured relational DB" },
        { value: "option_1", label: "SQLite", description: "File-based embedded DB" },
        { value: "option_2", label: "DuckDB", description: "DuckDB" },
      ],
    });
    expect(extracted?.respond({ call_q1: "option_1" })).toEqual({
      outcome: { outcome: "selected", optionId: "option_1" },
    });
    expect(extracted?.respond({ call_q1: "DuckDB" })).toEqual({
      outcome: { outcome: "selected", optionId: "option_2" },
    });
    expect(extracted?.respond({})).toBeUndefined();
  });

  it("ignores normal tool permission requests", () => {
    const permissionRequest: EffectAcpSchema.RequestPermissionRequest = {
      sessionId: "sess-1",
      toolCall: {
        toolCallId: "perm_1",
        title: "Run ls",
        kind: "execute",
        status: "pending",
        rawInput: { command: "ls" },
      },
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject_once", name: "Reject", kind: "reject_once" },
      ],
    };
    expect(extractCommandCodePermissionQuestion(permissionRequest)).toBeUndefined();
  });
});

describe("extractCommandCodeSubagentUpdate", () => {
  it("extracts Agent tool calls as subagent updates", () => {
    const runningTool = {
      toolCallId: "agent_1",
      title: "Agent",
      status: "in_progress",
      data: {
        name: "Agent",
        rawInput: {
          description: "List top-level folders",
          prompt: "List only the top-level folders.",
          subagent_type: "explore",
        },
      },
    } as unknown as AcpToolCallState;

    expect(extractCommandCodeSubagentUpdate(runningTool)).toEqual({
      nativeTaskId: "agent_1",
      childSessionId: null,
      prompt: "List only the top-level folders.",
      title: "List top-level folders",
      model: null,
      status: "running",
      result: null,
    });
    expect(isCommandCodeProvisionalSubagentTool(runningTool)).toBe(false);
  });

  it("marks Agent tool calls without decoded input yet as provisional", () => {
    const provisionalTool = {
      toolCallId: "agent_2",
      title: "Agent",
      status: "pending",
      data: {
        name: "Agent",
        rawInput: {},
      },
    } as unknown as AcpToolCallState;

    expect(isCommandCodeProvisionalSubagentTool(provisionalTool)).toBe(true);
    expect(extractCommandCodeSubagentUpdate(provisionalTool)).toBeUndefined();
  });
});

describe("makeCommandCodeSessionUpdateNormalizer", () => {
  it("converts task_create and task_update calls into live ACP plan updates", () => {
    const normalize = makeCommandCodeSessionUpdateNormalizer();

    const create1 = normalize({
      sessionId: "sess-1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tc_1",
        title: "task_create",
        kind: "other",
        status: "pending",
        rawInput: { subject: "Create hello.py" },
      },
    });
    expect(create1.update).toEqual({
      sessionUpdate: "plan",
      entries: [{ content: "Create hello.py", priority: "medium", status: "pending" }],
    });

    const create1Done = normalize({
      sessionId: "sess-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc_1",
        status: "completed",
        content: [
          { type: "content", content: { type: "text", text: "Task #10 created: Create hello.py" } },
        ],
      },
    });
    expect(create1Done.update).toEqual({
      sessionUpdate: "plan",
      entries: [{ content: "Create hello.py", priority: "medium", status: "pending" }],
    });

    const update1 = normalize({
      sessionId: "sess-1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tu_1",
        title: "task_update",
        kind: "other",
        status: "pending",
        rawInput: { taskId: "10", status: "in_progress" },
      },
    });
    expect(update1.update).toEqual({
      sessionUpdate: "plan",
      entries: [{ content: "Create hello.py", priority: "medium", status: "in_progress" }],
    });

    const update1Done = normalize({
      sessionId: "sess-1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tu_2",
        title: "task_update",
        kind: "other",
        status: "completed",
        rawInput: { taskId: "10", status: "completed" },
      },
    });
    expect(update1Done.update).toEqual({
      sessionUpdate: "plan",
      entries: [{ content: "Create hello.py", priority: "medium", status: "completed" }],
    });
  });

  it("converts todo_write calls into ACP plan updates", () => {
    const normalize = makeCommandCodeSessionUpdateNormalizer();
    const result = normalize({
      sessionId: "sess-2",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tw_1",
        title: "todo_write",
        kind: "think",
        status: "pending",
        rawInput: {
          todos: [
            { content: "Step 1", status: "completed" },
            { content: "Step 2", status: "in_progress" },
            { content: "Step 3", status: "pending" },
          ],
        },
      },
    });
    expect(result.update).toEqual({
      sessionUpdate: "plan",
      entries: [
        { content: "Step 1", priority: "medium", status: "completed" },
        { content: "Step 2", priority: "medium", status: "in_progress" },
        { content: "Step 3", priority: "medium", status: "pending" },
      ],
    });
  });
});
