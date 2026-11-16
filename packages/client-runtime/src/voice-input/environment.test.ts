import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  EnvironmentId,
  type EnvironmentSpeechModel,
} from "@t3tools/contracts";
import { encodeSpeechPcmRequest, speechPcm16ToFloat32 } from "@t3tools/shared/speech";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as RpcHttp from "../rpc/http.ts";
import {
  downloadSpeechSynthesisModel,
  finishOpenRouterSignIn,
  installEnvironmentSpeechModel,
  isSpeechModelBusyError,
  startSpeechSynthesis,
  transcribeEnvironmentPcm,
} from "./environment.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const PREPARED: PreparedConnection = {
  environmentId: ENVIRONMENT_ID,
  label: "Remote environment",
  httpBaseUrl: "https://remote.example.test",
  socketUrl: "wss://remote.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "token" },
  target: new BearerConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: "Remote environment",
    connectionId: "connection-1",
  }),
};

const model = (
  state: EnvironmentSpeechModel["state"],
  active: boolean,
): EnvironmentSpeechModel => ({
  id: "voxtral-mini",
  name: "Voxtral Mini",
  description: "",
  size: 1,
  languages: ["en"],
  accuracy: 1,
  speed: 1,
  recommended: false,
  supportsStreaming: false,
  supportsLanguageDetection: false,
  supportsTranslation: false,
  active,
  state,
});

describe("installEnvironmentSpeechModel", () => {
  it.effect.each([
    {
      name: "keeps the current model after a cancelled download",
      downloaded: model("downloadable", false),
      selects: false,
    },
    {
      name: "selects the model once its download finishes",
      downloaded: model("installed", false),
      selects: true,
    },
    {
      name: "leaves a model already in use alone",
      downloaded: model("installed", true),
      selects: false,
    },
  ])("$name", ({ downloaded, selects }) =>
    Effect.gen(function* () {
      const paths: string[] = [];
      const client = HttpClient.make((request) => {
        const path = new URL(request.url).pathname;
        paths.push(path);
        const answer = path.endsWith("/select") ? model("installed", true) : downloaded;
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, Response.json({ models: [answer] })),
        );
      });

      const { models } = yield* installEnvironmentSpeechModel(PREPARED, downloaded.id).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );

      expect(paths).toEqual([
        "/api/voice/models/download",
        ...(selects ? ["/api/voice/models/select"] : []),
      ]);
      expect(models[0]?.active).toBe(selects || downloaded.active);
    }),
  );

  it.effect("keeps the current model when cancellation leaves the weights installed", () =>
    Effect.gen(function* () {
      const downloaded = model("installed", false);
      const client = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(
              new URL(request.url).pathname.endsWith("/select")
                ? { models: [model("installed", true)] }
                : { models: [downloaded], cancelled: true },
            ),
          ),
        ),
      );
      const { models } = yield* installEnvironmentSpeechModel(PREPARED, downloaded.id).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );
      expect(models).toEqual([downloaded]);
    }),
  );
});

describe("isSpeechModelBusyError", () => {
  it.effect.each([
    { reason: "speech_busy", busy: true },
    { reason: "invalid_command", busy: false },
  ])("is $busy when a model download is refused with $reason", ({ reason, busy }) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        downloadSpeechSynthesisModel(SPEECH_PREPARED, "kokoro").pipe(
          Effect.provide(
            RpcHttp.layerRemoteHttpClient(() =>
              Promise.resolve(
                Response.json(
                  {
                    _tag: "EnvironmentRequestInvalidError",
                    code: "invalid_request",
                    reason,
                    traceId: "trace-1",
                  },
                  { status: 400 },
                ),
              ),
            ),
          ),
        ),
      );
      expect(isSpeechModelBusyError(error)).toBe(busy);
    }),
  );
});

describe("transcribeEnvironmentPcm", () => {
  const s16le = new Uint8Array(new Int16Array([16384, -32768]).buffer);
  it.effect.each([
    { name: "uploads 16-bit PCM as recorded to a server that reads it", voicePcm16: true },
    { name: "widens 16-bit PCM to Float32 for an older server", voicePcm16: false },
  ])("$name", ({ voicePcm16 }) =>
    Effect.gen(function* () {
      let body: ArrayBuffer | undefined;
      yield* transcribeEnvironmentPcm(
        {
          ...SPEECH_PREPARED,
          descriptor: {
            environmentId: SPEECH_PREPARED.environmentId,
            label: "Speech",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "1.0.0",
            capabilities: { repositoryIdentity: true, voicePcm16 },
          },
        },
        { s16le },
        DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        () => true,
      ).pipe(
        Effect.provide(
          RpcHttp.layerRemoteHttpClient(async (input, init) => {
            body = await new Request(input, init).arrayBuffer();
            return Response.json({ text: "hello" });
          }),
        ),
      );
      expect(new Uint8Array(body!)).toEqual(
        encodeSpeechPcmRequest(
          voicePcm16 ? { s16le } : speechPcm16ToFloat32(s16le),
          DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        ),
      );
    }),
  );
});

describe("finishOpenRouterSignIn", () => {
  it.effect("fails with the environment's sign-in error instead of a fetch failure", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        finishOpenRouterSignIn(SPEECH_PREPARED, "state", "code").pipe(
          Effect.provide(
            RpcHttp.layerRemoteHttpClient(() =>
              Promise.resolve(
                Response.json(
                  { _tag: "OpenRouterSignInError", reason: "rejected" },
                  { status: 422 },
                ),
              ),
            ),
          ),
        ),
      );
      expect(error._tag).toBe("OpenRouterSignInError");
      expect(error.message).toBe("OpenRouter didn’t accept this sign-in. Sign in again.");
    }),
  );
});
