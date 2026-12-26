import { useMessages } from "gt-react";
import { scopeThreadRef } from "@t2code/client-runtime/environment";
import { spaceActorLabel } from "@t2code/client-runtime/spaces";
import { resolveProviderInstanceDisplayName } from "@t2code/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t2code/contracts/baseSchemas";
import type { SpaceActor } from "@t2code/contracts/spaces";

import { useThreadShell } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";

/** An agent's or a sync's name, from its session's provider when the session is loaded. */
export function useSpaceAgentActor(environmentId: EnvironmentId, actor: SpaceActor) {
  const resolve = useMessages();
  const providers = useEnvironmentProviders();
  const threadId = actor.kind === "agent" ? actor.threadId : undefined;
  const threadRef = threadId === undefined ? null : scopeThreadRef(environmentId, threadId);
  const shell = useThreadShell(threadRef);
  const instanceId = shell
    ? (shell.runtime?.providerInstanceId ?? shell.modelSelection.instanceId)
    : null;
  const provider = instanceId
    ? providers.get(environmentId)?.find((entry) => entry.instanceId === instanceId)
    : undefined;
  const name = spaceActorLabel(
    actor,
    { providerName: provider ? resolveProviderInstanceDisplayName(provider) : undefined },
    resolve,
  );
  return { name, threadRef: shell === null ? null : threadRef };
}
