import type { MarkdownRenderingCapability, PluginCapability } from "@jmfederico/pi-web/plugin-api";

function isMarkdown(value: unknown): value is MarkdownRenderingCapability {
  return typeof value === "object" && value !== null && "render" in value && typeof value.render === "function";
}

/** The host owns parsing, syntax extensions, sanitization and preview lifetimes. */
export const markdownRendering: PluginCapability<MarkdownRenderingCapability> = {
  pluginId: "pi-web", id: "markdown-rendering", version: 1,
  parse(value) {
    if (!isMarkdown(value)) {
      throw new Error("Code Review requires pi-web/markdown-rendering v1 (PI WEB >=1.202611.1)");
    }
    return value;
  },
};
