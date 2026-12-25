import { useQuery } from "@tanstack/react-query";
import { gradesAPI } from "../api";
import { BAREME_DEFAUT } from "../utils/bareme";
import { useAcademyKey } from "./useEntityContext";

/**
 * Barème de saisie des notes d'un élève pour l'année (20 par défaut, 10 si l'académie
 * l'a choisi pour la maternelle ou le primaire). Sans élève choisi : 20.
 * Le serveur refait toujours le contrôle et la conversion.
 */
export default function useBaremeEleve(studentId, schoolYearId) {
  const academyKey = useAcademyKey();
  const q = useQuery({
    queryKey: ["grades-bareme", academyKey, studentId, schoolYearId || null],
    queryFn: () => gradesAPI.bareme(studentId, schoolYearId || undefined),
    enabled: Boolean(studentId),
    staleTime: 60000,
  });
  return Number(q.data?.data?.bareme) === 10 ? 10 : BAREME_DEFAUT;
}
