import { describe, expect, it } from "vite-plus/test";

import { ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@t2code/contracts";
import * as DateTime from "effect/DateTime";
import { compactT2McpToolOutput } from "@t2code/shared/toolOutput";

import {
  resolveViewedImageAsset,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupSummaryKind,
  toolItemForDisplay,
  type WorkLogPresentationEntry,
  workEntryIndicatesToolFailure,
  workEntryDisplayIndicatesToolFailure,
  workEntriesViewedImagePaths,
  workEntriesViewedImages,
  workEntryViewedImagePath,
} from "./presentation.js";

function commandItem(
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: "command_execution" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "command_execution" }> {
  return {
    id: TurnItemId.make("command"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-09-08T00:00:00.000Z"),
    type: "command_execution",
    input: 'rg "command not found"',
    ...fields,
  };
}

describe("liveThoughtLine", () => {
  it.each([
    [
      "Use **bold**, ***both***, 这是**重点**内容 and **Read**/**Write**.",
      "Use bold, both, 这是重点内容 and Read/Write.",
    ],
    ["Use foo**bar**baz now.", "Use foobarbaz now."],
    [
      "Use **API**s, (**a note**) and **npm test**(ci) now.",
      "Use APIs, (a note) and npm test(ci) now.",
    ],
    ["Check **/usr/bin/** now.", "Check /usr/bin/ now."],
    ["Check **/usr/bin** now.", "Check /usr/bin now."],
    [
      "Check **/path with spaces/** now, then **/my dir/**.",
      "Check /path with spaces/ now, then /my dir/.",
    ],
    ["**Exploring apps/web/**\n\nI need to look at the rows.", "Exploring apps/web/"],
    ["Use **multiple\nlines** now.", "Use multiple lines now."],
    ["**Inspecting the repo\n\nCheck packages/**", "Inspecting the repo Check packages/**"],
    [
      "Compare **/*.ts, packages/**/src/**/*.ts, and dist/**.",
      "Compare **/*.ts, packages/**/src/**/*.ts, and dist/**.",
    ],
    [
      "Compare **/*.ts, **/foo/**, and dist/**, then verify **bold**/path and (a+b)**2 = 4.",
      "Compare **/*.ts, **/foo/**, and dist/**, then verify bold/path and (a+b)**2 = 4.",
    ],
    ["Ignore **\\node_modules and build\\** here.", "Ignore **\\node_modules and build\\** here."],
    [
      "Compute 2**3 = 8, (a+b)**(n-1), arr[i]**2, and 2 ** 3.",
      "Compute 2**3 = 8, (a+b)**(n-1), arr[i]**2, and 2 ** 3.",
    ],
    [
      "Square (a+b)**2 and (c)**(d), then f(**opts).",
      "Square (a+b)**2 and (c)**(d), then f(**opts).",
    ],
    ["Redacted ****1234 here.", "Redacted ****1234 here."],
    ["Search `**/foo/**` and `2**3` next.", "Search **/foo/** and 2**3 next."],
    ["Check **the `**/*.ts` glob** in dist/** now.", "Check the **/*.ts glob in dist/** now."],
  ])("strips bold markers and keeps literal double asterisks in %j", (thought, expected) => {
    expect(liveThoughtLine(thought)).toBe(expected);
  });

  it.each([
    ["See [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) now.", "See Foo now."],
    ["See [Foo](https://example.com/a\\)b) now.", "See Foo now."],
    ["See ![diagram](img_(1).png) and [docs](https://x.dev).", "See diagram and docs."],
  ])("keeps only the label of a markdown link in %j", (thought, expected) => {
    expect(liveThoughtLine(thought)).toBe(expected);
  });
});

describe("workEntryIndicatesToolFailure", () => {
  const base = {
    id: "w1",
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
  };

  it.each([
    [{ exitCode: 2 }, true],
    [{ output: "sh: missing-command: command not found" }, true],
    [{ output: `${"x".repeat(32_768)} command not found` }, false],
  ] as const)(
    "preserves command failure state after removing displayed output: %j",
    (fields, failed) => {
      const structuredPayload = commandItem(fields);
      const entry: WorkLogPresentationEntry = {
        ...base,
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
        structuredPayload,
      };
      expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(failed);
      expect(JSON.stringify(toolItemForDisplay(structuredPayload))).not.toContain('"output":');
    },
  );

  it.each([
    "logs/app.log:12: Error: ENOENT: no such file or directory",
    "fixtures/ci.txt:3: Process exited with exit code 2",
  ])("trusts a zero exit code over failure text in the output and command: %s", (output) => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      tone: "tool",
      itemType: "command_execution",
      toolLifecycleStatus: "completed",
      command: 'rg -n "ENOENT|exit code" logs fixtures',
      structuredPayload: commandItem({ output, exitCode: 0, outputIndicatesFailure: true }),
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("ignores failure phrases in reasoning text", () => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      label: "Thinking",
      tone: "thinking",
      itemType: "reasoning",
      toolLifecycleStatus: "completed",
      detail: "That exit code 2 is just from listing the deleted directory, which is expected.",
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("does not treat error text in a command as rendered failure", () => {
    const entry = {
      ...base,
      label: "Ran command",
      tone: "tool",
      toolLifecycleStatus: "completed",
      command: 'rg "file not found"',
      detail: "Found 3 matches",
    } satisfies WorkLogPresentationEntry;

    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);

    expect(workEntryIndicatesToolFailure(entry)).toBe(true);
    expect(workEntryDisplayIndicatesToolFailure({ ...entry, detail: "File not found" })).toBe(true);
  });
});

describe("resolveWorkEntryToolPresentation", () => {
  it("presents and summarizes every T2 tool using the same structured identity", () => {
    for (const tool of T2_MCP_TOOL_NAMES) {
      const entry: WorkLogPresentationEntry = {
        id: tool,
        createdAt: "2026-09-19T00:00:00.000Z",
        tone: "tool",
        label: "Custom provider title",
        toolData: { server: "t2-code", tool },
        toolLifecycleStatus: "completed",
        itemType: "dynamic_tool",
        toolSource: { key: "t2-code", name: "T2 Code", kind: "integration" },
      };
      const presentation = resolveWorkEntryToolPresentation(entry);
      expect(presentation, tool).not.toBeNull();
      expect(presentation?.displayName, tool).not.toContain(tool);
      const summary = summarizeToolGroup([entry]);
      expect(summary.summary, tool).not.toMatch(/Used (?:1 tool|T2 Code integration)/);
      expect(summary.hasFailure, tool).toBe(false);
      const failed = { ...entry, toolLifecycleStatus: "failed" as const };
      expect(resolveWorkEntryToolPresentation(failed)?.displayName, tool).toMatch(/^Failed to /);
      expect(summarizeToolGroup([failed]).hasFailure, tool).toBe(true);
      expect(summarizeToolGroup([failed]).summary, tool).toMatch(
        /^(?:Tried to |Requested thread creation)/,
      );
    }
  });

  it.each([
    ["t2_project_list", "Listing projects", "Listed projects"],
    ["t2_project_clone", "Cloning a repository", "Cloned a repository"],
    ["t2_project_create", "Registering a project", "Registered a project"],
    ["t2_thread_launch", "Launching a project thread", "Launched a project thread"],
    ["t2_queue_edit", "Editing a queued message", "Edited a queued message"],
    ["t2_pending_request_respond", "Answering pending questions", "Answered pending questions"],
    ["t2_thread_configure", "Setting thread model", "Set thread model"],
    ["t2_thread_fork", "Forking this thread", "Requested a fork of this thread"],
    ["t2_thread_send_attachments", "Sending attachments", "Sent attachments"],
    ["run_scheduled_task_now", "Running a scheduled task", "Requested a run of a scheduled task"],
    ["t2_workflow_stop", "Stopping a workflow", "Requested a stop for a workflow"],
  ])("labels %s through its lifecycle", (tool, running, completed) => {
    expect(resolveWorkEntryToolPresentation({ label: `T2-code.${tool}` })?.displayName).toBe(
      running,
    );
    expect(
      resolveWorkEntryToolPresentation({
        label: `T2-code.${tool}`,
        toolLifecycleStatus: "completed",
      })?.displayName,
    ).toBe(completed);
  });

  it("summarizes workflow stop targets separately from their parent thread", () => {
    const entry = {
      id: "workflow-stop",
      createdAt: "2026-10-07T00:00:00.000Z",
      tone: "tool",
      label: "Custom title",
      itemType: "dynamic_tool",
      toolLifecycleStatus: "completed",
      toolData: {
        server: "t2-code",
        tool: "t2_workflow_stop",
        arguments: { threadId: "parent", subagentId: "workflow-1" },
        result: {},
      },
    } satisfies WorkLogPresentationEntry;
    expect(
      summarizeToolGroup([
        entry,
        entry,
        {
          ...entry,
          toolData: {
            ...entry.toolData,
            arguments: { threadId: "parent", subagentId: "workflow-2" },
          },
        },
        {
          ...entry,
          toolData: {
            ...entry.toolData,
            tool: "t2_thread_interrupt",
            arguments: { threadId: "parent" },
          },
        },
      ]),
    ).toEqual({
      summary: "Requested stops for 2 workflows and requested interrupts for 1 thread",
      hasFailure: false,
    });
  });

  it("summarizes project tools from MCP arguments and results without claiming failed effects", () => {
    const entry: WorkLogPresentationEntry = {
      id: "clone",
      createdAt: "2026-09-19T00:00:00.000Z",
      tone: "tool",
      label: "Custom title",
      itemType: "dynamic_tool",
      toolLifecycleStatus: "completed",
      toolData: {
        server: "t2-code",
        tool: "t2_project_clone",
        arguments: { url: "https://github.com/acme/repo" },
        result: { cwd: "/tmp/repo" },
      },
    };
    const list = { ...entry, toolData: { server: "t2-code", tool: "t2_project_list" } };
    expect(summarizeToolGroup([list, entry])).toEqual({
      summary: "Listed projects 1 time and cloned 1 repository",
      hasFailure: false,
    });
    const failed = {
      ...entry,
      toolData: { toolName: "T2-code.t2_project_clone", rawOutput: { isError: true } },
    };
    expect(summarizeToolGroup([entry, failed])).toEqual({
      summary: "Cloned 1 repository",
      hasFailure: true,
    });
  });

  it("does not summarize a foreign structured identity as T2 work", () => {
    const entry: WorkLogPresentationEntry = {
      id: "foreign",
      createdAt: "2026-09-19T00:00:00.000Z",
      tone: "tool",
      label: "t2_project_clone",
      toolLifecycleStatus: "completed",
      toolData: { server: "another-server", tool: "t2_project_clone" },
    };
    expect(summarizeToolGroup([entry]).summary).toBe("Used 1 tool");
  });

  it("shows returned MCP errors as failures even in the live activity row", () => {
    const entry: WorkLogPresentationEntry = {
      id: "clone",
      createdAt: "2026-09-19T00:00:00.000Z",
      tone: "tool",
      label: "T2-code.t2_project_clone",
      toolLifecycleStatus: "inProgress",
      itemType: "dynamic_tool",
      toolData: { output: { isError: true } },
    };
    expect(resolveWorkEntryToolPresentation(entry)?.displayName).toBe(
      "Failed to clone a repository",
    );
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(true);
    const childFailure = {
      ...entry,
      label: "T2-code.task_status",
      toolLifecycleStatus: "completed" as const,
      toolData: { output: { taskId: "child", status: "failed", summary: "command not found" } },
    };
    expect(workEntryDisplayIndicatesToolFailure(childFailure)).toBe(false);
  });
  it.each([
    "mcp__t2-code__preview_click",
    "mcp__t2_code__preview_click",
    "mcp__t2code__preview_click",
    "T2-code.preview_click",
    "t2-code · preview_click completed",
    "t2_code/preview_click",
    "preview_click",
  ])("recognizes browser tool names across providers: %s", (label) => {
    expect(resolveWorkEntryToolPresentation({ label })).toEqual({
      displayName: "Clicking in the preview browser",
      icon: "browser",
    });
  });

  it("uses structured MCP identity when the provider supplies a custom title", () => {
    expect(
      resolveWorkEntryToolPresentation({
        label: "Tool call complete",
        toolTitle: "Inspect the current page",
        toolData: { server: "t2-code", tool: "preview_snapshot", result: { title: "Example" } },
      }),
    ).toEqual({ displayName: "Taking a snapshot of the preview page", icon: "browser" });
  });

  it("names the reported outcome when it contradicts the row's verb", () => {
    const row = (tool: string, output: unknown) =>
      resolveWorkEntryToolPresentation({
        label: `T2-code.${tool}`,
        toolLifecycleStatus: "completed",
        toolData: { output: compactT2McpToolOutput(`t2-code.${tool}`, output) },
      })?.displayName;
    expect(row("pull_request_create", { number: 470, created: false })).toBe(
      "Found 1 open pull request",
    );
    expect(row("pull_request_create", { number: 470, created: true })).toBe(
      "Opened a pull request",
    );
    expect(row("ci_rerun", { number: 883, checks: [] })).toBe("Found no failed checks to re-run");
    expect(row("ci_rerun", { number: 883, checks: [{ name: "ci", rerun: true }] })).toBe(
      "Re-ran CI",
    );
    expect(row("pull_request_merge", { number: 1, state: "open" })).toBe(
      "Queued 1 pull request to merge",
    );
  });

  it("distinguishes pull request searches from unqueried lists in rows and groups", () => {
    const list: WorkLogPresentationEntry = {
      id: "pull-request-list",
      createdAt: "2026-01-01T00:00:00.000Z",
      label: "T2-code.pull_request_list",
      tone: "tool",
      itemType: "dynamic_tool",
      toolLifecycleStatus: "completed",
      toolData: { input: { state: "open" } },
    };
    const search = {
      ...list,
      id: "pull-request-search",
      toolData: { input: { query: "is:pr is:open gitlab" }, output: { pullRequests: [] } },
    };
    expect(resolveWorkEntryToolPresentation(list)?.displayName).toBe("Listed pull requests");
    expect(resolveWorkEntryToolPresentation(search)?.displayName).toBe("Searched pull requests");
    expect(
      resolveWorkEntryToolPresentation({
        ...search,
        toolData: { input: { args: search.toolData.input } },
      })?.displayName,
    ).toBe("Searched pull requests");
    expect(
      resolveWorkEntryToolPresentation({
        ...search,
        toolLifecycleStatus: "failed",
      })?.displayName,
    ).toBe("Failed to search pull requests");
    expect(summarizeToolGroup([search, { ...search, id: "second-query" }]).summary).toBe(
      "Searched pull requests 2 times",
    );
  });

  it("uses the summary's state only when the provider omitted a lifecycle status", () => {
    const entry = { label: "T2-code.preview_click" };
    expect(resolveWorkEntryToolPresentation(entry, "inProgress")?.displayName).toBe(
      "Clicking in the preview browser",
    );
    expect(resolveWorkEntryToolPresentation(entry, "completed")?.displayName).toBe(
      "Clicked in the preview browser",
    );
    expect(
      resolveWorkEntryToolPresentation({ ...entry, toolLifecycleStatus: "completed" }, "inProgress")
        ?.displayName,
    ).toBe("Clicked in the preview browser");
    expect(
      resolveWorkEntryToolPresentation({ ...entry, toolLifecycleStatus: "failed" }, "completed")
        ?.displayName,
    ).toBe("Failed to click in the preview browser");
  });

  it.each([
    ["https://github.com/acme/web/pull/7", "PR #7"],
    ["https://gitlab.com/acme/web/-/merge_requests/7", "MR #7"],
  ])("names a linked change request with its host's term (%s)", (url, target) => {
    expect(
      resolveWorkEntryToolPresentation({
        label: "T2-code.link_pull_request",
        toolLifecycleStatus: "completed",
        toolData: { arguments: { url } },
      })?.displayName,
    ).toMatch(new RegExp(` ${target}$`));
  });

  it("does not brand unknown tools or another server's matching tool name", () => {
    for (const label of [
      "mcp__github__preview_click",
      "t2-code.unknown_tool",
      "t2-code.toString",
      "Search files",
    ]) {
      expect(resolveWorkEntryToolPresentation({ label })).toBeNull();
    }
    expect(
      resolveWorkEntryToolPresentation({
        label: "preview_click",
        toolData: { server: "another-server", tool: "preview_click" },
      }),
    ).toBeNull();
  });
});

describe("resolveViewedImageAsset", () => {
  it("requests the file the agent read when its name holds %, # or ?", () => {
    const path = "/Users/me/.grok/sessions/%2FUsers%2Fme%2Fproject/shot #1?/1.jpg";
    expect(
      resolveViewedImageAsset(path, { threadId: ThreadId.make("thread"), workspaceRoot: "/repo" }),
    ).toEqual({
      resource: { _tag: "media-file", threadId: ThreadId.make("thread"), path },
      alt: "1.jpg",
      srcFragment: "",
    });
  });

  it("still decodes a file URL", () => {
    expect(
      resolveViewedImageAsset("file:///repo/my%20shot.png", { threadId: ThreadId.make("thread") })
        ?.resource.path,
    ).toBe("/repo/my shot.png");
  });
});

describe("workEntryViewedImagePath", () => {
  it("withholds a Read's image preview until the Read has finished", () => {
    const read: WorkLogPresentationEntry = {
      id: "read",
      createdAt: "2026-01-01T00:00:00.000Z",
      label: "Read",
      tone: "tool",
      itemType: "dynamic_tool",
      viewedImagePath: "/repo/out/later3.png",
    };

    expect(workEntryViewedImagePath({ ...read, toolLifecycleStatus: "inProgress" })).toBeNull();
    expect(workEntryViewedImagePath({ ...read, toolLifecycleStatus: "completed" })).toBe(
      "/repo/out/later3.png",
    );
  });
});

describe("workEntriesViewedImages", () => {
  const read = (
    id: string,
    path: string,
    toolLifecycleStatus: NonNullable<WorkLogPresentationEntry["toolLifecycleStatus"]>,
  ): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
    tone: "tool",
    itemType: "dynamic_tool",
    viewedImagePath: path,
    toolLifecycleStatus,
  });

  it("marks an image pending until a Read of it finishes", () => {
    expect(
      workEntriesViewedImages([
        read("done", "/repo/a.png", "completed"),
        read("running", "/repo/b.png", "inProgress"),
        read("missing", "/repo/c.png", "failed"),
        read("again", "/repo/a.png", "inProgress"),
      ]),
    ).toEqual([
      { path: "/repo/a.png", pending: false },
      { path: "/repo/b.png", pending: true },
    ]);
    expect(
      workEntriesViewedImages([
        read("running", "/repo/b.png", "inProgress"),
        read("done", "/repo/b.png", "completed"),
      ]),
    ).toEqual([{ path: "/repo/b.png", pending: false }]);
  });

  it("orders the finished images like the strip shows them", () => {
    expect(
      workEntriesViewedImagePaths([
        read("first", "/repo/a.png", "inProgress"),
        read("other", "/repo/b.png", "completed"),
        read("again", "/repo/a.png", "completed"),
      ]),
    ).toEqual(["/repo/a.png", "/repo/b.png"]);
  });
});

it("distinguishes saved file globs from content searches in a tool group", () => {
  const search = (pattern: string, title: string): WorkLogPresentationEntry => ({
    id: pattern,
    createdAt: "2026-09-08T00:00:00.000Z",
    label: title,
    tone: "tool",
    itemType: "file_search",
    structuredPayload: { ...commandItem(), type: "file_search", pattern, title },
  });
  const glob = search("**/*.ts", "Searched files **/*.ts in src");
  const grep = search("files TODO", "Searched files TODO");

  expect(toolGroupSummaryKind([glob])).toBe("file-search");
  expect(toolGroupSummaryKind([grep])).toBe("code-search");
  expect(summarizeToolGroup([glob, grep]).summary).toBe("Searched files and searched code 1 time");
});

describe("summarizeToolGroup read counts", () => {
  const read = (id: string, filePath: string, offset?: number): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-11-27T00:00:00.000Z",
    label: "Read",
    tone: "tool",
    itemType: "dynamic_tool",
    toolTitle: "Read",
    toolLifecycleStatus: "completed",
    structuredPayload: {
      id: TurnItemId.make(id),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-11-27T00:00:00.000Z"),
      type: "dynamic_tool",
      toolName: "Read",
      input: offset === undefined ? { file_path: filePath } : { file_path: filePath, offset },
    },
  });

  it("counts a file read in several chunks once, as edits do", () => {
    expect(
      summarizeToolGroup([
        read("a1", "/repo/src/a.ts"),
        read("a2", "/repo/src/a.ts", 200),
        read("b", "/repo/src/b.ts"),
      ]).summary,
    ).toBe("Read 2 files");
  });

  it("counts filenames that differ only by trailing whitespace as separate files", () => {
    expect(
      summarizeToolGroup([
        read("a", "report.txt"),
        read("b", "report.txt "),
        read("c", "report.txt "),
      ]).summary,
    ).toBe("Read 2 files");
  });
});

describe("summarizeToolGroup approvals", () => {
  const command: WorkLogPresentationEntry = {
    id: "command",
    createdAt: "2026-11-27T00:00:00.000Z",
    label: "pwd",
    tone: "tool",
    itemType: "command_execution",
    command: "pwd",
    toolLifecycleStatus: "completed",
  };
  const approval: WorkLogPresentationEntry = {
    id: "approval",
    createdAt: "2026-11-27T00:00:00.000Z",
    label: "Approval requested",
    tone: "tool",
    itemType: "approval_request",
    requestKind: "command",
    toolLifecycleStatus: "completed",
  };

  it("does not count the approval for a step as a tool of its own", () => {
    expect(summarizeToolGroup([command, approval]).summary).toBe("Ran 1 command");
    expect(toolGroupSummaryKind([command, approval])).toBe("command");
  });

  it("still summarizes a group that only holds an approval", () => {
    expect(summarizeToolGroup([approval]).summary).toBe("Used 1 tool");
  });
});
