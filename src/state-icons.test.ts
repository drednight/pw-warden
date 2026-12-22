import { describe, expect, it } from "vitest";

import { stateIconFrames, stateIconsHtml } from "./state-icons";

describe("state-icons: иконки статусов", () => {
  it("находит иконку статуса по ID навыка", () => {
    expect(stateIconFrames(2374)).toEqual([477]);
    const html = stateIconsHtml(2374);
    expect(html).toContain("state-ico");
    expect(html).toContain("background-position:-464px -224px");
    expect(html).toContain("background-size:512px 512px");
  });

  it("пусто для неизвестного навыка", () => {
    expect(stateIconFrames(999999)).toEqual([]);
    expect(stateIconsHtml(999999)).toBe("");
  });
});
