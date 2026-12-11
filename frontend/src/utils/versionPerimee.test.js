import { describe, it, expect, beforeEach, vi } from "vitest";
import { estErreurChargementModule, rechargerUneFois, signalerPuisRecharger } from "./versionPerimee";

describe("versionPerimee", () => {
  beforeEach(() => sessionStorage.clear());

  it("reconnaît les erreurs de module introuvable des navigateurs", () => {
    expect(estErreurChargementModule(new TypeError("Failed to fetch dynamically imported module: https://x/assets/index-CnWUVqyn.js"))).toBe(true);
    expect(estErreurChargementModule(new TypeError("Importing a module script failed."))).toBe(true);
    expect(estErreurChargementModule(new Error("error loading dynamically imported module"))).toBe(true);
    expect(estErreurChargementModule(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(estErreurChargementModule(null)).toBe(false);
  });

  it("ne recharge qu'une fois (pas de boucle)", () => {
    const recharger = vi.fn();
    expect(rechargerUneFois(1_000_000, recharger)).toBe(true);
    expect(rechargerUneFois(1_010_000, recharger)).toBe(false);
    expect(recharger).toHaveBeenCalledTimes(1);
    expect(rechargerUneFois(1_040_000, recharger)).toBe(true);
  });

  it("recharge APRÈS l'envoi du signalement (l'incident n'est plus perdu)", async () => {
    const ordre = [];
    let terminer;
    const envoyer = vi.fn(() => new Promise((r) => { terminer = () => { ordre.push("envoyé"); r(); }; }));
    const recharger = vi.fn(() => ordre.push("rechargé"));
    const fin = signalerPuisRecharger(new Error("Failed to fetch dynamically imported module"), { envoyer, recharger, delaiMax: 5000 });
    await new Promise((r) => setTimeout(r, 20));
    expect(envoyer).toHaveBeenCalledWith(expect.objectContaining({ type: "chunk" }));
    expect(recharger).not.toHaveBeenCalled();                  // pas de rechargement avant l'envoi
    terminer();
    await fin;
    expect(ordre).toEqual(["envoyé", "rechargé"]);
  });

  it("recharge quand même si le serveur ne répond pas (plafond)", async () => {
    const recharger = vi.fn();
    await signalerPuisRecharger(new Error("ChunkLoadError"), { envoyer: () => new Promise(() => {}), recharger, delaiMax: 30 });
    expect(recharger).toHaveBeenCalledTimes(1);
  });

  it("recharge quand même si l'envoi échoue", async () => {
    const recharger = vi.fn();
    await signalerPuisRecharger(new Error("ChunkLoadError"), { envoyer: () => Promise.reject(new Error("réseau")), recharger, delaiMax: 5000 });
    expect(recharger).toHaveBeenCalledTimes(1);
  });
});
