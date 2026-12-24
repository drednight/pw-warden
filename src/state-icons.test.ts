import { describe, expect, it } from "vitest";

import { stateIconFrames, stateIconsHtml, teamStateDesc, teamStateIconFrame, teamStateIconHtml, teamStateName } from "./state-icons";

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

  it("знает TeamState из пакета 125: иконка и название", () => {
    expect(teamStateName(64)).toBe("Железный покров");
    expect(teamStateDesc(64)).toBe("Повышает физическую защиту.");
    expect(teamStateIconFrame(64)).toBe(230);
    expect(teamStateName(595)).toBe("Волшебный доспех");
    expect(teamStateIconFrame(596)).toBe(664);
    const html = teamStateIconHtml(64, "Железный покров");
    expect(html).toContain("team-state-ico");
    expect(html).toContain('title="Железный покров"');
    expect(html).toContain("background-position:");
    expect(teamStateIconFrame(999999)).toBeUndefined();
    expect(teamStateName(999999)).toBe("статус 999999");
    expect(teamStateIconHtml(999999)).toBe("");
  });
});
