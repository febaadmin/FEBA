/**
 * « Bulletin de rattachement » d'une note existante : bulletin enregistré présélectionné,
 * choix limités à la configuration de l'année DE LA NOTE, jamais de retour silencieux au
 * bulletin 1 tant que la configuration n'est pas chargée.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("../../hooks/useEntityContext", () => ({ useAcademyKey: () => "a1" }));
vi.mock("../../api", () => ({ bulletinsAPI: { configuration: vi.fn() } }));

import { bulletinsAPI } from "../../api";
import ChampBulletinRattachement from "./ChampBulletinRattachement";

const note = (extra) => ({ id: 7, period: "T1", bulletin: 1, school_year: 4, ...extra });

function afficher(n, value, onChange = () => {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><ChampBulletinRattachement note={n} value={value} onChange={onChange} /></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  bulletinsAPI.configuration.mockResolvedValue({ data: { trimestres: { T1: 2, T2: 2, T3: 1 } } });
});

describe("bulletin de rattachement d'une note", () => {
  it("présélectionne le bulletin enregistré et permet de passer de B1 à B2", async () => {
    const onChange = vi.fn();
    afficher(note(), 1, onChange);
    const champ = screen.getByLabelText("Bulletin de rattachement");
    expect(champ).toHaveValue("1");
    expect(await screen.findByRole("option", { name: "Bulletin 2" })).toBeInTheDocument();
    expect(champ).toBeEnabled();
    fireEvent.change(champ, { target: { value: "2" } });
    expect(onChange).toHaveBeenCalledWith(2);
    expect(bulletinsAPI.configuration).toHaveBeenCalledWith(4);           // année de la note
  });

  it("présélectionne B2 pour une note du bulletin 2 et annonce le retour vers B1", async () => {
    const { rerender } = afficher(note({ bulletin: 2 }), 2);
    expect(screen.getByLabelText("Bulletin de rattachement")).toHaveValue("2");
    const qc = new QueryClient();
    rerender(<QueryClientProvider client={qc}><ChampBulletinRattachement note={note({ bulletin: 2 })} value={1} onChange={() => {}} /></QueryClientProvider>);
    expect(await screen.findByTestId("edition-bulletin-deplacement")).toHaveTextContent("du bulletin 2 au bulletin 1 du T1");
  });

  it("garde B2 tant que la configuration n'est pas chargée (jamais de repli sur B1)", () => {
    bulletinsAPI.configuration.mockReturnValue(new Promise(() => {}));
    afficher(note({ bulletin: 2 }), 2);
    const champ = screen.getByLabelText("Bulletin de rattachement");
    expect(champ).toHaveValue("2");
    expect(champ).toBeDisabled();
  });

  it("T3 à un seul bulletin : choix bloqué et expliqué", async () => {
    afficher(note({ period: "T3" }), 1);
    expect(await screen.findByText("Le T3 n'a qu'un bulletin cette année.")).toBeInTheDocument();
    expect(screen.getByLabelText("Bulletin de rattachement")).toBeDisabled();
  });

  it("note d'examen : pas de choix", () => {
    afficher(note({ period: "exam" }), 1);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Note d'examen : bulletin d'examen (unique).")).toBeInTheDocument();
  });
});
