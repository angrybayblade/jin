import { join } from "node:path";
import { jinHome, type WorkspaceConfig } from "../config";
import { bridgeNames, bridgeProvider, bridgeProviders } from "./bridge";
import { cwsProvider } from "./cws";
import { gitProvider } from "./git";
import { AdapterError, type WorkspaceAdapter, type WorkspaceProvider } from "./types";

/** The kinds of workspace built into jin. Adding one to jin is adding it here. */
export const PROVIDERS: WorkspaceProvider[] = [cwsProvider, gitProvider];

/** Older configs name cws by its old name. */
const ALIASES: Record<string, string> = { composio: "cws" };
export const providerId = (id: string) => ALIASES[id] ?? id;

/**
 * Every kind of workspace this jin knows: the built-in ones, then the bridges installed in
 * $JIN_HOME/bridges (adapters/bridge). Built-in ones come first, so a folder that more than one
 * kind would take is taken by a built-in kind unless its kind is chosen.
 */
export function providers(home = jinHome()): WorkspaceProvider[] {
  return [...PROVIDERS, ...bridgeProviders(PROVIDERS.map((p) => p.id), home)];
}

export function provider(id: string, home = jinHome()): WorkspaceProvider {
  const builtIn = PROVIDERS.find((x) => x.id === providerId(id));
  if (builtIn) return builtIn;
  if (bridgeNames(home).includes(id)) return bridgeProvider(id, home);
  throw new AdapterError(`unknown workspace kind ${id} (built in: ${PROVIDERS.map((x) => x.id).join(", ")}; a bridge goes in ${join(home, "bridges", id)})`);
}

export function createAdapter(config: WorkspaceConfig): WorkspaceAdapter {
  return provider(config.adapter).create(config);
}

export * from "./types";
export * from "./detect";
