import {
  T2_PROJECT_FILE_NAME,
  type EnvironmentId,
  type ProjectReadFileResult,
  type T2ProjectFile,
} from "@t2code/contracts";
import { parseT2ProjectFile } from "@t2code/shared/t2ProjectFile";
import { executeAtomQuery } from "@t2code/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

function toT2ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  result: ProjectReadFileResult | null,
): T2ProjectFile | null {
  const data = resolveProjectFileQueryData(
    environmentId,
    workspaceRoot,
    T2_PROJECT_FILE_NAME,
    result,
  );
  if (data === null || data.exists === false || data.truncated) return null;
  return parseT2ProjectFile(data.contents);
}

export async function readT2ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<T2ProjectFile | null> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    getProjectFileQueryAtom(environmentId, workspaceRoot, T2_PROJECT_FILE_NAME),
    { reportDefect: false, reportFailure: false, signal },
  );
  return toT2ProjectFile(
    environmentId,
    workspaceRoot,
    result._tag === "Success" ? result.value : null,
  );
}

/** The project's t2.json from an earlier read, or `undefined` when none has loaded yet. */
export function peekT2ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): T2ProjectFile | null | undefined {
  const result = appAtomRegistry.get(
    getProjectFileQueryAtom(environmentId, workspaceRoot, T2_PROJECT_FILE_NAME),
  );
  return AsyncResult.isSuccess(result)
    ? toT2ProjectFile(environmentId, workspaceRoot, result.value)
    : undefined;
}
