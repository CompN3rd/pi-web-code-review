import type { ReactiveControllerHost } from "lit";
import type { LocalizedMessages, MessageDefinition, MessageDefinitions, MessageValues, PluginLocalization } from "@jmfederico/pi-web/plugin-api";

/** Host-boundary adapter; translation lookup itself is covered by PI WEB. */
export function localizationFixture() {
  let catalog: Record<string, string> = {};
  let direction: "ltr" | "rtl" = "ltr";
  const listeners = new Set<() => void | Promise<void>>();
  const namespaces: string[] = [];
  const localization: PluginLocalization = {
    get preferences() { return { language: "en", formatLocale: "en" }; },
    language: "en", get direction() { return direction; }, ready: Promise.resolve(),
    message: (message, description) => ({ message, description }),
    registerMessages<Definitions extends MessageDefinitions>(namespace: string, definitions: Definitions): LocalizedMessages<Definitions> {
      namespaces.push(namespace);
      const t = (key: string, values: MessageValues = {}) => {
        const definition: MessageDefinition | undefined = definitions[key];
        return (catalog[key] ?? definition?.message ?? key).replace(/\{(\w+)(?:, number)?\}/gu, (match, name: string) => String(values[name] ?? match));
      };
      return { t, rich: t };
    },
    registerCatalog: () => () => undefined,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    controller(host: ReactiveControllerHost) {
      let unsubscribe: (() => void) | undefined;
      const controller = {
        hostConnected() { unsubscribe = localization.subscribe(() => { host.requestUpdate(); }); },
        hostDisconnected() { unsubscribe?.(); unsubscribe = undefined; },
      };
      host.addController(controller);
      return controller;
    },
    number: (value) => String(value), date: () => "", time: () => "", relativeTime: () => "", list: (values) => [...values].join(", "),
  };
  return {
    localization, namespaces,
    update(next: Record<string, string>, nextDirection: "ltr" | "rtl" = "ltr") {
      catalog = next; direction = nextDirection;
      for (const listener of listeners) void listener();
    },
    get subscribers() { return listeners.size; },
  };
}
