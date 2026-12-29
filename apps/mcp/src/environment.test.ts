import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionState,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ExecutionEnvironmentDescriptor,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Socket from "effect/socket/Socket";

import { check, pair, supportOf } from "./access.ts";
import { commandFailure, Environments, layer } from "./environment.ts";
import { redeemPairingLinks } from "./devicePairing.ts";
import { layer as registryLayer, Registry, type ServerRecord } from "./registry.ts";

const descriptor = (
  serverVersion: string,
  orchestrationProtocolVersion?: number,
): ExecutionEnvironmentDescriptor => ({
  environmentId: EnvironmentId.make("env"),
  label: "Server",
  platform: { os: "linux", arch: "x64" },
  serverVersion,
  ...(orchestrationProtocolVersion === undefined ? {} : { orchestrationProtocolVersion }),
  capabilities: { repositoryIdentity: true },
});
const encodeDescriptor = Schema.encodeSync(ExecutionEnvironmentDescriptor);
const encodeSession = Schema.encodeSync(AuthSessionState);

const record = (id: string): ServerRecord => ({
  id,
  name: id,
  environmentId: `env-${id}`,
  url: `https://${id}.example.test/`,
  token: "token",
  enabled: true,
  pairedAt: "2026-09-28T12:00:00.000Z",
  expiresAt: "2026-10-28T12:00:00.000Z",
});

/**
 * Paired servers reached over HTTP. `servers` maps each host to the descriptor
 * it serves, or null while it answers only with 503; tests change it to upgrade one.
 */
function pairedServers(servers: Map<string, ExecutionEnvironmentDescriptor | null>) {
  const httpClient = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const served = servers.get(url.hostname.split(".")[0]!);
      const response =
        served === null || served === undefined
          ? new Response(null, { status: 503 })
          : Response.json(
              url.pathname === "/.well-known/t3/environment"
                ? encodeDescriptor(served)
                : { authenticated: true },
            );
      return HttpClientResponse.fromWeb(request, response);
    }),
  );
  const registry = Registry.of({
    state: Effect.succeed({
      publicUrl: null,
      servers: [...servers.keys()].map(record),
    }),
    update: () => Effect.die("unused"),
  });
  const services = Layer.mergeAll(
    Layer.succeed(HttpClient.HttpClient, httpClient),
    Layer.succeed(Socket.WebSocketConstructor, () => {
      throw new Error("no sockets in this test");
    }),
  );
  return {
    services,
    environments: layer.pipe(
      Layer.provide(Layer.succeed(Registry, registry)),
      Layer.provide(services),
    ),
  };
}

const v1 = descriptor("0.0.45");
const v2 = descriptor("0.0.46", ORCHESTRATION_PROTOCOL_VERSION);
const v3 = descriptor("0.0.47", ORCHESTRATION_PROTOCOL_VERSION + 1);

describe("orchestration protocol detection", () => {
  it("supports only its own protocol, and reads a missing one as protocol 1", () => {
    expect(supportOf(v1)).toEqual({ status: "too_old", serverVersion: "0.0.45" });
    expect(supportOf(descriptor("0.0.45", 1))).toEqual({
      status: "too_old",
      serverVersion: "0.0.45",
    });
    expect(supportOf(v2)).toEqual({ status: "supported" });
    expect(supportOf(v3)).toEqual({ status: "too_new", serverVersion: "0.0.47" });
  });

  it.effect("reports a too-old server on the admin page, and never guesses from a failure", () => {
    const fixture = pairedServers(
      new Map([
        ["old", v1],
        ["gone", null],
      ]),
    );
    return Effect.gen(function* () {
      expect(yield* check(record("old"))).toEqual({ status: "too_old", serverVersion: "0.0.45" });
      expect(yield* check(record("gone"))).toMatchObject({ status: "unreachable" });
    }).pipe(Effect.provide(fixture.services));
  });
});

const bridgePermissions = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthDiagnosticsReadScope,
  AuthSourceControlWriteScope,
];

/** A current server whose bridge token holds `permissions`, and which records token requests. */
function grantingServer(permissions: ReadonlyArray<AuthEnvironmentScope>) {
  const tokenRequests: Array<URLSearchParams> = [];
  const session = encodeSession({
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
      serverUpdateScope: AuthEnvironmentMaintainScope,
    },
    scopes: [],
    permissions,
  });
  const httpClient = HttpClient.make((request, url) =>
    Effect.sync(() => {
      if (url.pathname === "/oauth/token" && request.body._tag === "Uint8Array") {
        tokenRequests.push(new URLSearchParams(new TextDecoder().decode(request.body.body)));
      }
      const body =
        url.pathname === "/.well-known/t3/environment"
          ? encodeDescriptor(v2)
          : url.pathname === "/oauth/token"
            ? {
                access_token: "token",
                issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
                token_type: "Bearer",
                expires_in: 2_592_000,
                scope: permissions.join(" "),
              }
            : session;
      return HttpClientResponse.fromWeb(request, Response.json(body));
    }),
  );
  return { tokenRequests, services: Layer.succeed(HttpClient.HttpClient, httpClient) };
}

describe("bridge permissions", () => {
  it.effect("takes every permission the link grants, so it can pair other devices", () => {
    const server = grantingServer(bridgePermissions);
    return Effect.gen(function* () {
      yield* pair("https://home.example.test/pair#token=pairing-token");
      expect(server.tokenRequests.map((body) => body.get("scope"))).toEqual([null]);
    }).pipe(Effect.provide(server.services));
  });

  it.effect("refreshes a server it already has from a bundle instead of refusing it", () => {
    const server = grantingServer(bridgePermissions);
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const registry = yield* Registry.pipe(
        Effect.provide(registryLayer(yield* fileSystem.makeTempDirectoryScoped())),
      );
      const redeem = (links: ReadonlyArray<string>) =>
        redeemPairingLinks(links).pipe(Effect.provideService(Registry, registry));
      yield* registry.update((state) =>
        Result.succeed({
          ...state,
          servers: [{ ...record("desk"), environmentId: "env", token: "old" }],
        }),
      );
      expect(
        yield* redeem(["https://home.example.test/pair#token=a", "not a pairing link"]),
      ).toMatchObject([
        { _tag: "Refreshed", id: "desk" },
        { _tag: "Failed", name: "not a pairing link" },
      ]);
      expect((yield* registry.state).servers).toMatchObject([{ id: "desk", token: "token" }]);
    }).pipe(Effect.scoped, Effect.provide([server.services, NodeServices.layer]));
  });

  it.effect(
    "flags a token paired before usage and source control had their own permissions",
    () => {
      const legacy = grantingServer([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
      const current = grantingServer(bridgePermissions);
      return Effect.gen(function* () {
        expect(yield* check(record("home")).pipe(Effect.provide(legacy.services))).toMatchObject({
          status: "connected",
          granted: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          missing: [AuthDiagnosticsReadScope, AuthSourceControlWriteScope],
        });
        expect(yield* check(record("home")).pipe(Effect.provide(current.services))).toMatchObject({
          status: "connected",
          missing: [],
        });
      });
    },
  );

  it.effect("reports permissions the token holds beyond the ones the bridge asks for", () => {
    const broad = grantingServer([...bridgePermissions, AuthEnvironmentMaintainScope]);
    return Effect.gen(function* () {
      expect(yield* check(record("home"))).toMatchObject({
        status: "connected",
        granted: [
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
          AuthEnvironmentMaintainScope,
          AuthDiagnosticsReadScope,
          AuthSourceControlWriteScope,
        ],
        missing: [],
      });
    }).pipe(Effect.provide(broad.services));
  });
});

describe("commandFailure", () => {
  it("calls a command refused only when the server refused it", () => {
    const stop = {
      type: "thread.stop",
      commandId: CommandId.make("command"),
      threadId: ThreadId.make("thread"),
    } as const;
    const refused = commandFailure(
      "home",
      stop,
      new OrchestrationV2DispatchCommandError({
        commandId: stop.commandId,
        commandType: stop.type,
        message: "Thread is deleted.",
      }),
    );
    expect(refused.message).toContain("did not accept the stop. Thread is deleted.");
    expect(refused.state).toBeUndefined();
    const lost = commandFailure("home", stop, new Cause.TimeoutError());
    expect(lost).toMatchObject({ code: "command_unconfirmed", state: "unknown" });
    expect(lost.message).toContain("may still have been applied");
  });
});

describe("environments on servers with another protocol", () => {
  it.effect("are hidden from listings and rejected by name, until the server is upgraded", () => {
    const servers = new Map<string, ExecutionEnvironmentDescriptor | null>([
      ["home", v2],
      ["work", v1],
      ["lab", v3],
    ]);
    const fixture = pairedServers(servers);
    return Effect.gen(function* () {
      const environments = yield* Environments;
      expect((yield* environments.enabled).map((environment) => environment.id)).toEqual(["home"]);
      const rejected = yield* Effect.flip(environments.get("work"));
      expect(rejected).toMatchObject({ code: "server_too_old" });
      expect(rejected.message).toContain("disabled automatically");
      expect(rejected.message).toContain("0.0.45");
      const ahead = yield* Effect.flip(environments.get("lab"));
      expect(ahead).toMatchObject({ code: "server_too_new" });
      expect(ahead.message).toContain("Update the bridge");
      expect(yield* Effect.flip(environments.get("gone"))).toMatchObject({
        code: "unknown_server",
      });

      servers.set("work", descriptor("0.0.46", ORCHESTRATION_PROTOCOL_VERSION));
      expect((yield* environments.enabled).map((environment) => environment.id)).toEqual([
        "home",
        "work",
      ]);
      expect((yield* environments.get("work")).id).toBe("work");
    }).pipe(Effect.provide(fixture.environments));
  });

  it.effect("keeps an unreachable server listed, so its own call reports why", () => {
    const fixture = pairedServers(new Map([["home", null]]));
    return Effect.gen(function* () {
      const environments = yield* Environments;
      expect((yield* environments.enabled).map((environment) => environment.id)).toEqual(["home"]);
    }).pipe(Effect.provide(fixture.environments));
  });
});
