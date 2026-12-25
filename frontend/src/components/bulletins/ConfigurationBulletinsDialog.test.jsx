/**
 * Configuration des bulletins (1 ou 2 par trimestre) : lecture, enregistrement
 * confirmé par le serveur, verrou affiché quand le bulletin 2 a des données,
 * refus du serveur (409) affiché tel quel, mode « Toutes les Académies ».
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

let modeToutes = false;
vi.mock("../../context/AcademyContext", () => ({
  useAcademy: () => ({ isAllAcademies: modeToutes, activeAcademy: modeToutes ? null : { name: "FEBA Campus" } }),
}));
vi.mock("../../hooks/useEntityContext", () => ({ useAcademyKey: () => "a1" }));
vi.mock("../ui/Modal", () => ({
  default: ({ open, title, children }) => (open ? <div role="dialog" aria-label={title}>{children}</div> : null),
}));
vi.mock("../../api", () => ({
  schoolsAPI: { years: () => Promise.resolve({ data: [{ id: 4, name: "2026-2027", is_current: true }] }) },
  bulletinsAPI: { configuration: vi.fn(), setConfiguration: vi.fn() },
}));

import { bulletinsAPI } from "../../api";
import ConfigurationBulletinsDialog from "./ConfigurationBulletinsDialog";

function ouvrir() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><ConfigurationBulletinsDialog open onClose={() => {}} /></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  modeToutes = false;
  bulletinsAPI.configuration.mockResolvedValue({ data: {
    school_year: 4, trimestres: { T1: 2, T2: 2, T3: 1 }, enregistree: true,
    verrous: { T1: "3 note(s) et 0 bulletin(s) déjà rattachés au bulletin 2", T2: null, T3: null } } });
});

describe("configuration des bulletins", () => {
  it("affiche 2/2/1 et enregistre le passage du T3 à deux bulletins", async () => {
    bulletinsAPI.setConfiguration.mockResolvedValue({ data: {
      school_year: 4, trimestres: { T1: 2, T2: 2, T3: 2 }, enregistree: true, verrous: { T1: "x", T2: null, T3: null } } });
    ouvrir();
    expect(await screen.findByTestId("cfg-T1-2")).toBeChecked();
    expect(screen.getByTestId("cfg-T2-2")).toBeChecked();
    expect(screen.getByTestId("cfg-T3-1")).toBeChecked();
    expect(screen.getByTestId("cfg-enregistrer")).toBeDisabled();       // rien de modifié
    fireEvent.click(screen.getByTestId("cfg-T3-2"));
    fireEvent.click(screen.getByTestId("cfg-enregistrer"));
    await waitFor(() => expect(bulletinsAPI.setConfiguration).toHaveBeenCalledWith(
      { school_year: "4", T1: 2, T2: 2, T3: 2 }));
    expect(await screen.findByTestId("cfg-message")).toHaveTextContent("enregistrée par le serveur");
  });

  it("verrou : le T1 ne peut pas repasser à 1 bulletin quand le bulletin 2 a des notes", async () => {
    ouvrir();
    expect(await screen.findByTestId("cfg-T1-1")).toBeDisabled();
    expect(screen.getByText(/3 note\(s\)/)).toBeInTheDocument();
    expect(screen.getByTestId("cfg-T2-1")).not.toBeDisabled();
  });

  it("affiche le refus du serveur sans prétendre avoir enregistré", async () => {
    bulletinsAPI.setConfiguration.mockRejectedValue({ response: { status: 409, data: {
      T2: "Impossible de passer à 1 bulletin : 1 note(s) et 0 bulletin(s) déjà rattachés au bulletin 2." } } });
    ouvrir();
    fireEvent.click(await screen.findByTestId("cfg-T2-1"));
    fireEvent.click(screen.getByTestId("cfg-enregistrer"));
    const msg = await screen.findByTestId("cfg-message");
    expect(msg).toHaveTextContent("Impossible de passer à 1 bulletin");
    expect(msg).toHaveAttribute("role", "alert");
  });

  it("mode « Toutes les Académies » : aucune lecture ni écriture", async () => {
    modeToutes = true;
    ouvrir();
    expect(screen.getByText(/Sélectionnez d'abord une académie/)).toBeInTheDocument();
    expect(screen.queryByTestId("cfg-enregistrer")).toBeNull();
    expect(bulletinsAPI.configuration).not.toHaveBeenCalled();
  });
});

describe("barème des notes", () => {
  const baremes = (m = 20, p = 20) => ({
    maternelle: { bareme: m, modifiable: true, classes: ["Maternelle 2"] },
    primaire: { bareme: p, modifiable: true, classes: ["CE1", "CM2"] },
    college: { bareme: 20, modifiable: false, classes: ["6ème"] },
    lycee: { bareme: 20, modifiable: false, classes: [] },
  });

  beforeEach(() => {
    bulletinsAPI.configuration.mockResolvedValue({ data: {
      school_year: 4, trimestres: { T1: 2, T2: 2, T3: 1 }, enregistree: true,
      verrous: { T1: null, T2: null, T3: null }, baremes: baremes(), bulletins_a_regenerer: 0 } });
  });

  it("20 par défaut partout ; 10 proposé seulement pour la maternelle et le primaire", async () => {
    ouvrir();
    expect(await screen.findByTestId("cfg-bareme-maternelle-20")).toBeChecked();
    expect(screen.getByTestId("cfg-bareme-primaire-20")).toBeChecked();
    expect(screen.getByTestId("cfg-bareme-college-20")).toBeChecked();
    expect(screen.getByTestId("cfg-bareme-college-20")).toBeDisabled();
    expect(screen.queryByTestId("cfg-bareme-college-10")).toBeNull();
    expect(screen.queryByTestId("cfg-bareme-lycee-10")).toBeNull();
    expect(screen.getByTestId("cfg-bareme-classes-primaire")).toHaveTextContent("CE1, CM2");
    expect(screen.getByTestId("cfg-bareme-classes-lycee")).toHaveTextContent("Aucune classe");
  });

  it("passer le primaire sur 10 envoie le barème au serveur et annonce les PDF à régénérer", async () => {
    bulletinsAPI.setConfiguration.mockResolvedValue({ data: {
      school_year: 4, trimestres: { T1: 2, T2: 2, T3: 1 }, enregistree: true,
      verrous: { T1: null, T2: null, T3: null }, baremes: baremes(20, 10), bulletins_a_regenerer: 3 } });
    ouvrir();
    fireEvent.click(await screen.findByTestId("cfg-bareme-primaire-10"));
    expect(screen.getByTestId("cfg-bareme-consequence")).toHaveTextContent("PDF à régénérer");
    // Après l'enregistrement, le serveur renvoie le nouvel état à toute relecture.
    bulletinsAPI.configuration.mockResolvedValue({ data: {
      school_year: 4, trimestres: { T1: 2, T2: 2, T3: 1 }, enregistree: true,
      verrous: { T1: null, T2: null, T3: null }, baremes: baremes(20, 10), bulletins_a_regenerer: 3 } });
    fireEvent.click(screen.getByTestId("cfg-enregistrer"));
    await waitFor(() => expect(bulletinsAPI.setConfiguration).toHaveBeenCalledWith(
      { school_year: "4", T1: 2, T2: 2, T3: 1, baremes: { maternelle: 20, primaire: 10 } }));
    expect(await screen.findByTestId("cfg-bulletins-a-regenerer")).toHaveTextContent("3 bulletin(s)");
  });
});
