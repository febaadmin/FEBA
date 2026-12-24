import { describe, it, expect, beforeEach, vi } from "vitest";
import { estErreurChargementModule, oublierSignalements, rechargerUneFois, signalerErreurInterface, signalerPuisRecharger } from "./versionPerimee";

describe("versionPerimee", () => {
  beforeEach(() => { sessionStorage.clear(); oublierSignalements(); });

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

describe("ERR-016F73 : signalement d'une erreur d'affichage", () => {
  beforeEach(() => oublierSignalements());

  it("n'envoie qu'une fois par minute la même erreur sur la même page (pas de boucle de réessais)", async () => {
    const envoyer = vi.fn(() => Promise.resolve());
    const e = new TypeError("x is undefined");
    await signalerErreurInterface("rendu", e, envoyer, 1000);
    await signalerErreurInterface("rendu", e, envoyer, 2000);
    await signalerErreurInterface("rendu", e, envoyer, 30000);
    expect(envoyer).toHaveBeenCalledTimes(1);
    await signalerErreurInterface("rendu", e, envoyer, 62000);          // après une minute : nouvelle occurrence
    await signalerErreurInterface("rendu", new Error("autre"), envoyer, 62001);   // autre erreur : envoyée
    expect(envoyer).toHaveBeenCalledTimes(3);
  });

  it("un échec d'envoi ne lève jamais d'erreur (pas d'erreur sur l'erreur)", async () => {
    const envoyer = vi.fn(() => Promise.reject(new Error("réseau")));
    await expect(signalerErreurInterface("rendu", new Error("y"), envoyer, 1)).resolves.toBeUndefined();
  });

  it("un doublon attend l'envoi en cours (le rechargement ne coupe pas le signalement)", async () => {
    let terminer;
    const envoyer = vi.fn(() => new Promise((r) => { terminer = r; }));
    const e = new Error("Failed to fetch dynamically imported module: /assets/x.js");
    const premier = signalerErreurInterface("chunk", e, envoyer, 1);
    const second = signalerErreurInterface("chunk", e, envoyer, 2);
    let fini = false;
    second.then(() => { fini = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(fini).toBe(false);                 // le doublon n'est pas résolu avant l'envoi réel
    terminer();
    await premier; await second;
    expect(fini).toBe(true);
    expect(envoyer).toHaveBeenCalledTimes(1);
  });
});
