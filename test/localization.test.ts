import { describe, expect, it } from "vitest";
import { createReviewText } from "../src/browser/localization.js";
import { localizationFixture } from "./localizationSupport.js";

describe("review message boundary", () => {
  it("localizes retained English notices while leaving external diagnostics unchanged", () => {
    const fixture = localizationFixture();
    const text = createReviewText(fixture.localization);
    fixture.update({ saved: "Comentario guardado", savedCount: "Guardados: {count}" });
    expect(text.t("Comment saved. Attach the updated review when ready.")).toBe("Comentario guardado");
    expect(text.t("savedCount", { count: text.number(2) })).toBe("Guardados: 2");
    expect(text.t("fatal: unknown revision main")).toBe("fatal: unknown revision main");
    fixture.update({});
    expect(text.t("saved")).toBe("Comment saved. Attach the updated review when ready.");
  });

  it("retains readable English for standalone adapters", () => {
    const text = createReviewText();
    expect(text.t("savedComments", { count: 2 })).toBe("Saved comments (2)");
    expect(text.t("unknown diagnostic")).toBe("unknown diagnostic");
  });
});
