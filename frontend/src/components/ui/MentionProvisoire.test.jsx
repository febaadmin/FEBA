import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import MentionProvisoire from "./MentionProvisoire";

describe("MentionProvisoire - une moyenne provisoire n'est jamais présentée comme officielle", () => {
  it("annonce les trimestres manquants d'une moyenne annuelle", () => {
    render(<MentionProvisoire statut="provisoire" manquants={["T3"]} />);
    expect(screen.getByTestId("moyenne-provisoire").textContent).toMatch(/Provisoire : T3 sans note/);
  });
  it("annonce le bulletin manquant d'un trimestre", () => {
    render(<MentionProvisoire statut="provisoire" manquants={[2]} />);
    expect(screen.getByTestId("moyenne-provisoire").textContent).toMatch(/bulletin 2 sans note/);
  });
  it("n'affiche rien pour une moyenne complète ou indisponible", () => {
    const { container, rerender } = render(<MentionProvisoire statut="complet" manquants={[]} />);
    expect(container.textContent).toBe("");
    rerender(<MentionProvisoire statut="indisponible" manquants={["T1", "T2", "T3"]} />);
    expect(container.textContent).toBe("");
  });
});
