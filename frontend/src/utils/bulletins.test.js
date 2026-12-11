import { describe, expect, it } from "vitest";
import { libellePeriodeBulletin, numeroUtile, trierBulletins } from "./bulletins";

const b = (period, numero, school_year = 1, extra = {}) => ({ period, numero, school_year, period_label: `P-${period}`, ...extra });

describe("libellés des bulletins par trimestre", () => {
  it("garde le libellé historique d'un trimestre à un seul bulletin", () => {
    const l = [b("T1", 1), b("T3", 1)];
    expect(libellePeriodeBulletin(l[1], l)).toBe("P-T3");
    expect(numeroUtile(l[0], l)).toBe(false);
  });
  it("numérote les deux bulletins d'un trimestre", () => {
    const l = [b("T1", 1), b("T1", 2)];
    expect(libellePeriodeBulletin(l[0], l)).toBe("P-T1 · Bulletin 1");
    expect(libellePeriodeBulletin(l[1], l)).toBe("P-T1 · Bulletin 2");
  });
  it("ne confond pas deux années ni l'annuel", () => {
    const l = [b("T1", 1, 1), b("T1", 2, 2), b("annual", 1)];
    expect(numeroUtile(l[0], l)).toBe(false);
    expect(numeroUtile(l[2], l)).toBe(false);
  });
  it("trie par trimestre puis par numéro", () => {
    const l = trierBulletins([b("annual", 1), b("T1", 2), b("T2", 1), b("T1", 1)]);
    expect(l.map((x) => `${x.period}${x.numero}`)).toEqual(["T11", "T12", "T21", "annual1"]);
  });
});
