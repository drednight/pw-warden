import { describe, expect, it } from "vitest";
import { skillIconFrame, skillIconHtml } from "./skill-icons";

describe("skill-icons: привязка иконок навыков", () => {
  it("находит кадр атласа для известного сетевого ID", () => {
    expect(skillIconFrame(1)).toBe(3814);
    expect(skillIconFrame(4054)).toBe(2194);
    expect(skillIconHtml(1)).toContain("skill-ico");
    expect(skillIconHtml(1)).toContain("background-position:-1632px -464px");
  });

  it("не рисует иконку для неизвестного или нулевого ID", () => {
    expect(skillIconFrame(0)).toBeUndefined();
    expect(skillIconFrame(999999)).toBeUndefined();
    expect(skillIconHtml(999999)).toBe("");
  });
});
