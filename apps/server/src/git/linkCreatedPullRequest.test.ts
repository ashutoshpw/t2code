import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  SourceControlProviderKind,
  ThreadId,
  type GitRunStackedActionResult,
  type RepositoryIdentity,
} from "@t2code/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { repositoryIdentityResolverTestLayer } from "../../testkit/PullRequestFixtures.ts";
import { linkCreatedPullRequest } from "./linkCreatedPullRequest.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");

const projectIdentity: RepositoryIdentity = {
  canonicalKey: "github.acme.test/platform/api",
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: "git@github.acme.test:Platform/API.git",
  },
  provider: SourceControlProviderKind.make("github"),
  displayName: "Platform/API",
  owner: "Platform",
  name: "API",
};

const trackedIdentity: RepositoryIdentity = {
  ...projectIdentity,
  canonicalKey: "github.acme.test/platform/tracked",
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: "git@github.acme.test:Platform/Tracked.git",
  },
  displayName: "Platform/Tracked",
  name: "Tracked",
};

function prResult(pr: GitRunStackedActionResult["pr"]): Pick<GitRunStackedActionResult, "pr"> {
  return { pr };
}

function makeTestLayer() {
  const databaseLayer = Layer.fresh(SqlitePersistence.layerMemory);
  const layerWorkspacePaths = Layer.succeed(WorkspacePaths.WorkspacePaths, {
    normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot.replace(/\/$/, "")),
    resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
      Effect.succeed({ absolutePath: `${workspaceRoot}/${relativePath}`, relativePath }),
  });
  const layerIdentities = repositoryIdentityResolverTestLayer((cwd) =>
    Effect.succeed(
      cwd === "/workspace/project"
        ? projectIdentity
        : cwd === "/work/tracked"
          ? trackedIdentity
          : null,
    ),
  );
  const layerFavicon = Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
    invalidate: () => Effect.void,
    resolvePath: () => Effect.succeed(null),
  });
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "link-created-pr" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    { databaseLayer, runEffectWorker: false },
  );
  const layerProjects = RuntimeLayer.layerProjectService.pipe(
    Layer.provideMerge(ProjectEnrichmentService.layer),
    Layer.provideMerge(layerWorkspacePaths),
    Layer.provideMerge(layerIdentities),
    Layer.provideMerge(layerFavicon),
    Layer.provideMerge(databaseLayer),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "link-created-pr-" })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return Layer.mergeAll(layerOrchestrator, layerProjects);
}

describe("createdPullRequestKey", () => {
  it("reads host and repository from the URL when it is recognisable", () => {
    expect(
      createdPullRequestKey(
        prResult({
          status: "created",
          number: 12,
          url: "https://github.com/Other/Fork/pull/12",
        }),
        project.repositoryIdentity,
      ),
    ).toEqual({
      host: "github.com",
      repository: "other/fork",
      number: 12,
      url: "https://github.com/Other/Fork/pull/12",
    });
  });

  it("falls back to the project's host and repository for an unreadable URL", () => {
    expect(
      createdPullRequestKey(
        prResult({ status: "opened_existing", number: 3, url: "https://ghe.internal/x/3" }),
        project.repositoryIdentity,
      ),
    ).toEqual({
      host: "github.acme.test",
      repository: "platform/api",
      number: 3,
      url: "https://ghe.internal/x/3",
    });
    expect(
      createdPullRequestKey(
        prResult({ status: "created", number: 3, url: "https://ghe.internal/x/3" }),
        undefined,
      ),
    ).toBeNull();
  });
});

describe("linkCreatedPullRequest", () => {
  it.effect("links a created pull request to the thread with source created", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const enrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;

      yield* projects.create({
        commandId: CommandId.make("command:project:create"),
        projectId: PROJECT_ID,
        title: "Project",
        workspaceRoot: "/workspace/project",
      });
      yield* enrichment.readRepositoryIdentity("/workspace/project");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:thread:create"),
        threadId: THREAD_ID,
        projectId: PROJECT_ID,
        title: "Thread",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });

      yield* linkCreatedPullRequest({
        threadId: THREAD_ID,
        result: prResult({
          status: "created",
          number: 42,
          url: "https://github.com/ashutoshpw/t2code/pull/42",
        }),
        cwd: "/work/project",
        commandId: Effect.succeed(CommandId.make("server:pr-created-link:1")),
      });
      // An unreadable URL is keyed by the repository the action ran in, not the project's.
      yield* linkCreatedPullRequest({
        threadId: THREAD_ID,
        result: prResult({ status: "created", number: 7, url: "https://ghe.internal/x/7" }),
        cwd: "/work/tracked",
        commandId: Effect.succeed(CommandId.make("server:pr-created-link:2")),
      });

      expect(
        (yield* Ref.get(commands)).map((command) => "repository" in command && command.repository),
      ).toEqual(["ashutoshpw/t2code", "platform/tracked"]);
      expect((yield* Ref.get(commands)).slice(0, 1)).toEqual([
        {
          type: "thread.pull-request.link",
          commandId: "server:pr-created-link:test",
          threadId: THREAD_ID,
          host: "github.com",
          repository: "ashutoshpw/t2code",
          number: 42,
          url: "https://github.com/ashutoshpw/t2code/pull/42",
          source: "created",
        },
      ]);
    }),
  );

  it.effect("dispatches nothing when the action produced no pull request", () =>
    Effect.gen(function* () {
      const { commands, dispatch } = yield* recordingDispatch();
      const layerDependencies = layerDependenciesFor(dispatch);
      yield* linkCreatedPullRequest({
        cwd: project.workspaceRoot,
        threadId: THREAD_ID,
        result: prResult({ status: "skipped_not_requested" }),
        commandId,
      }).pipe(Effect.provide(layerDependencies));
      yield* linkCreatedPullRequest({
        cwd: project.workspaceRoot,
        threadId: THREAD_ID,
        result: prResult({
          status: "created",
          url: "https://github.com/ashutoshpw/t2code/pull/42",
        }),
        commandId,
      }).pipe(Effect.provide(layerDependencies));

      expect(yield* Ref.get(commands)).toEqual([]);
    }),
  );

  it.effect("swallows an already-linked rejection and other dispatch failures", () =>
    Effect.gen(function* () {
      const rejecting: Orchestrator.OrchestratorV2Shape["dispatch"] = (command) =>
        Effect.fail(
          new Orchestrator.OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "already linked",
          }),
        );
      const result = prResult({
        status: "opened_existing",
        number: 7,
        url: "https://github.com/ashutoshpw/t2code/pull/7",
      });
      yield* linkCreatedPullRequest({
        cwd: project.workspaceRoot,
        threadId: THREAD_ID,
        result,
        commandId,
      }).pipe(Effect.provide(layerDependenciesFor(rejecting)));
      yield* linkCreatedPullRequest({
        cwd: project.workspaceRoot,
        threadId: THREAD_ID,
        result,
        commandId,
      }).pipe(Effect.provide(layerDependenciesFor(() => Effect.die(new Error("engine down")))));
      yield* linkCreatedPullRequest({
        cwd: project.workspaceRoot,
        threadId: THREAD_ID,
        result,
        commandId,
      }).pipe(
        Effect.provide(layerDependenciesFor(() => Effect.die(new Error("unreachable")), null)),
      );
    }),
  );
});

it.effect(
  "refreshes PR readers after a push from a thread or project, but not a local commit",
  () =>
    Effect.gen(function* () {
      const refreshed: Array<[string, boolean | undefined]> = [];
      const layerDependencies = Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadShell: () => Effect.succeed(v2PullRequestThread(thread)),
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          listShells: () => Effect.succeed([project]),
        }),
        Layer.mock(PullRequestService.PullRequestService)({
          refreshAfterTurn: (id, options) =>
            Effect.sync(() => {
              refreshed.push([id, options?.pushed]);
            }),
        }),
      );
      yield* refreshPushedPullRequests(
        { cwd: "/worktree", threadId: THREAD_ID },
        { push: { status: "pushed" } },
      ).pipe(Effect.provide(layerDependencies));
      yield* refreshPushedPullRequests(
        { cwd: project.workspaceRoot },
        { push: { status: "pushed" } },
      ).pipe(Effect.provide(layerDependencies));
      yield* refreshPushedPullRequests({ cwd: "/unrelated" }, { push: { status: "pushed" } }).pipe(
        Effect.provide(layerDependencies),
      );
      yield* refreshPushedPullRequests(
        { cwd: project.workspaceRoot, threadId: THREAD_ID },
        { push: { status: "skipped_not_requested" } },
      ).pipe(Effect.provide(layerDependencies));
      yield* refreshPushedPullRequests(
        { cwd: "/draft-worktree", projectId: PROJECT_ID },
        { push: { status: "pushed" } },
      ).pipe(Effect.provide(layerDependencies));
      expect(refreshed).toEqual([
        [PROJECT_ID, true],
        [PROJECT_ID, true],
        [PROJECT_ID, true],
      ]);
    }),
);
