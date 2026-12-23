import { REX_DESKTOP_GLOBAL, type RexDesktopBridge, type RexStatus } from "@t3tools/contracts/rex";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { OpenInPicker } from "../components/chat/OpenInPicker";
import { registerOpenFavoriteEditorCommand } from "../components/chat/OpenInPickerShortcut";
import { appAtomRegistry, AppAtomRegistryProvider } from "../rpc/atomRegistry";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
} from "../../test/fakeEnvironment";
import { act, render as renderUi } from "../../test/render";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer; the grants, commands and Rex status above it are the app's own
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const AVAILABLE: RexStatus = { available: true, hostId: "host" };

async function setup({
  host = AVAILABLE,
  rexChosen = false,
}: { host?: RexStatus; rexChosen?: boolean } = {}) {
  const openRex = vi.fn((_: { readonly cwd: string }) =>
    Effect.succeed({ clickId: "click", sessionId: "session", hostId: "host" }),
  );
  const select = vi.fn<RexDesktopBridge["select"]>(async () => "selected");
  const openEditor = vi.fn((_: { readonly cwd: string; readonly editor: string }) => Effect.void);
  window.localStorage.clear();
  if (rexChosen) window.localStorage.setItem("t3code:open-in-rex-preferred", "true");
  window[REX_DESKTOP_GLOBAL] = { available: async () => true, select };

  await using stack = new AsyncDisposableStack();
  // Rex's status and the Mac probe are cached, so each test starts from an empty registry.
  stack.defer(() => appAtomRegistry.reset());
  stack.defer(() => {
    delete window[REX_DESKTOP_GLOBAL];
    window.localStorage.clear();
  });
  stack.use(installFakeEnvironment([]));
  stack.use(answerRpc(WS_METHODS.rexStatus, () => Effect.succeed(host)));
  stack.use(answerRpc(WS_METHODS.rexOpen, (input: { readonly cwd: string }) => openRex(input)));
  stack.use(answerRpc(WS_METHODS.rexReport, () => Effect.void));
  stack.use(answerRpc(WS_METHODS.shellOpenInEditor, openEditor));
  stack.use(vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel"));
  // The app registers this command at startup (appInit).
  stack.defer(registerOpenFavoriteEditorCommand());
  stack.use(
    await renderUi(
      <AppAtomRegistryProvider>
        <OpenInPicker
          environmentId={ENVIRONMENT_ID}
          openFavoriteEditorShortcutLabel="⌘O"
          availableEditors={["vscode"]}
          openInCwd="/work/project"
          displayMode="panel"
        />
      </AppAtomRegistryProvider>,
    ),
  );

  const primaryLabel = () => document.querySelector('[aria-label^="Open in"]')?.textContent;
  const item = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) =>
      element.textContent?.startsWith(label),
    );
  const openMenu = async () => {
    const trigger = () => document.querySelector<HTMLButtonElement>('[aria-label="Choose editor"]');
    // Disabled until the session grant arrives.
    await vi.waitFor(() => expect(trigger()?.disabled).toBe(false));
    await act(async () => trigger()!.click());
  };
  const choose = async (label: string) => {
    await openMenu();
    await vi.waitFor(() => expect(item(label)).toBeDefined());
    await act(async () => item(label)!.click());
  };
  const pressOpenFavorite = () =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "o", metaKey: true, bubbles: true, cancelable: true }),
      );
    });

  const environment = stack.move();
  return {
    openRex,
    select,
    openEditor,
    openMenu,
    primaryLabel,
    item,
    choose,
    pressOpenFavorite,
    [Symbol.asyncDispose]: () => environment.disposeAsync(),
  };
}

describe("Rex as the preferred target", () => {
  it("choosing Rex makes it the primary and ⌘O opens it; choosing an editor takes it back", async () => {
    await using fixture = await setup();
    const { openRex, select, openEditor, openMenu, primaryLabel, item, choose, pressOpenFavorite } =
      fixture;
    expect(primaryLabel()).toBe("Open in VS Code");

    await choose("Rex");
    expect(openRex).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(primaryLabel()).toBe("Open in Rex"));
    expect(window.localStorage.getItem("t3code:open-in-rex-preferred")).toBe("true");

    await pressOpenFavorite();
    await vi.waitFor(() =>
      expect(select).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ sessionId: "session" }),
      ),
    );
    expect(openRex).toHaveBeenCalledExactlyOnceWith({ cwd: "/work/project" });
    expect(openEditor).not.toHaveBeenCalled();

    await openMenu();
    // The shortcut mark follows the primary.
    await vi.waitFor(() => expect(item("Rex")?.textContent).toBe("Rex⌘O"));
    expect(item("VS Code")?.textContent).toBe("VS Code");
    await act(async () => item("VS Code")!.click());
    await vi.waitFor(() => expect(primaryLabel()).toBe("Open in VS Code"));
    await pressOpenFavorite();
    await vi.waitFor(() => expect(openEditor).toHaveBeenCalledTimes(1));
    expect(openRex).toHaveBeenCalledTimes(1);
  });

  it("a Rex choice falls back to the preferred editor where Rex can't open", async () => {
    await using fixture = await setup({
      host: { available: false, reason: "rex server is not running" },
      rexChosen: true,
    });
    const { openRex, openEditor, openMenu, primaryLabel, item, pressOpenFavorite } = fixture;
    await openMenu();
    await vi.waitFor(() => expect(item("Rex: rex server is not running")).toBeDefined());
    expect(primaryLabel()).toBe("Open in VS Code");
    await pressOpenFavorite();
    await vi.waitFor(() => expect(openEditor).toHaveBeenCalledTimes(1));
    expect(openRex).not.toHaveBeenCalled();
    // The choice is kept for an environment where Rex works.
    expect(window.localStorage.getItem("t3code:open-in-rex-preferred")).toBe("true");
  });
});
