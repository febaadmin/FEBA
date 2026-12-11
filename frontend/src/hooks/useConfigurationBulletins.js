import { useQuery } from "@tanstack/react-query";
import { bulletinsAPI } from "../api";
import { useAcademyKey } from "./useEntityContext";

/**
 * Nombre de bulletins de chaque trimestre pour une année : {T1: 2, T2: 2, T3: 1}.
 * Source : le serveur (ConfigurationBulletins). Rien n'est codé en dur ici : passer le
 * T3 à deux bulletins dans la configuration fait apparaître « Bulletin 2 » partout.
 */
export function useConfigurationBulletins(schoolYearId) {
  const academyKey = useAcademyKey();
  const q = useQuery({
    queryKey: ["bulletins-configuration", academyKey, schoolYearId],
    queryFn: () => bulletinsAPI.configuration(schoolYearId),
    enabled: Boolean(schoolYearId),
    staleTime: 60000,
  });
  const trimestres = q.data?.data?.trimestres || null;
  return {
    trimestres,
    charge: q.isSuccess,
    /** Numéros proposés pour une période : [1] ou [1, 2] ; examen et annuel : [1]. */
    numeros: (periode) => {
      if (!["T1", "T2", "T3"].includes(periode)) return [1];
      const n = trimestres?.[periode] ?? 1;
      return n >= 2 ? [1, 2] : [1];
    },
  };
}
