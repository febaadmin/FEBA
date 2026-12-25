import { describe, it, expect } from "vitest";
import { formatNote, lireBareme, niveauNote } from "./bareme";
import { isValidGrade, gradePayloadValue } from "./gradeInput";

describe("formatage central des notes", () => {
  it("ajoute le dénominateur du barème renvoyé par le serveur, sans convertir", () => {
    expect(formatNote(14.5, 20)).toBe("14.50/20");
    expect(formatNote(7.25, 10)).toBe("7.25/10");
    expect(formatNote("16", { bareme: 10 })).toBe("16.00/10");   // aucune division : la valeur vient du serveur
    expect(formatNote(null, 20)).toBe("-");
    expect(formatNote(undefined, 10, { vide: "Aucune note" })).toBe("Aucune note");
  });

  it("barème inconnu ou absent : 20", () => {
    expect(lireBareme(undefined)).toBe(20);
    expect(lireBareme({})).toBe(20);
    expect(lireBareme({ bareme: 15 })).toBe(20);
    expect(lireBareme(null, { bareme: 10 })).toBe(10);
  });

  it("couleurs au même seuil proportionnel quel que soit le barème", () => {
    expect(niveauNote(14, 20)).toBe("bon");
    expect(niveauNote(7, 10)).toBe("bon");
    expect(niveauNote(10, 20)).toBe("moyen");
    expect(niveauNote(5, 10)).toBe("moyen");
    expect(niveauNote(9.99, 20)).toBe("faible");
    expect(niveauNote(4.99, 10)).toBe("faible");
    expect(niveauNote(null, 20)).toBeNull();
  });
});

describe("saisie dans le barème", () => {
  it("sur 20 : 0 à 20 ; 20.01 et les négatifs refusés", () => {
    expect(isValidGrade("20")).toBe(true);
    expect(isValidGrade("12,5")).toBe(true);
    expect(isValidGrade("20.01")).toBe(false);
    expect(isValidGrade("-1")).toBe(false);
  });

  it("sur 10 : 0 à 10 ; 10.01 et 16 refusés", () => {
    expect(isValidGrade("10", 10)).toBe(true);
    expect(isValidGrade("7,5", 10)).toBe(true);
    expect(isValidGrade("10.01", 10)).toBe(false);
    expect(isValidGrade("16", 10)).toBe(false);
    expect(gradePayloadValue("7,5", 10)).toBe("7.5");    // envoyée telle que saisie : le serveur convertit
    expect(gradePayloadValue("16", 10)).toBeNull();
  });
});
