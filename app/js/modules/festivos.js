// festivos.js — Festivos laborales de la Comunidad de Madrid.
// Única fuente de los festivos del calendario (Mes, Semana y Día).
//
// Fuentes oficiales (se añade un año nuevo cuando se publica su decreto):
// - 2026: Decreto 75/2025 (BOCM-20250925-16)
//         https://www.bocm.es/boletin/CM_Orden_BOCM/2025/09/25/BOCM-20250925-16.PDF
//         y BOE-A-2025-21667 https://www.boe.es/buscar/doc.php?id=BOE-A-2025-21667
// - 2027: Decreto 82/2026 (BOCM-20261001-19)
//         https://www.bocm.es/boletin/CM_Orden_BOCM/2026/10/01/BOCM-20261001-19.PDF
//         y BOE-A-2026-21254 https://www.boe.es/buscar/doc.php?id=BOE-A-2026-21254
//
// Solo festivos autonómicos/nacionales: los locales (Alcorcón, Móstoles) no van aquí.

const FESTIVOS = {
    // 2026
    "2026-01-01": "Año Nuevo",
    "2026-01-06": "Epifanía del Señor",
    "2026-04-02": "Jueves Santo",
    "2026-04-03": "Viernes Santo",
    "2026-05-01": "Fiesta del Trabajo",
    "2026-05-02": "Fiesta de la Comunidad de Madrid",
    "2026-08-15": "Asunción de la Virgen",
    "2026-10-12": "Fiesta Nacional de España",
    "2026-11-02": "Lunes siguiente a Todos los Santos",
    "2026-12-07": "Lunes siguiente al Día de la Constitución",
    "2026-12-08": "Inmaculada Concepción",
    "2026-12-25": "Natividad del Señor",
    // 2027
    "2027-01-01": "Año Nuevo",
    "2027-01-06": "Epifanía del Señor",
    "2027-03-19": "San José",
    "2027-03-25": "Jueves Santo",
    "2027-03-26": "Viernes Santo",
    "2027-05-01": "Fiesta del Trabajo",
    "2027-08-16": "Lunes siguiente a la Asunción de la Virgen",
    "2027-10-12": "Fiesta Nacional de España",
    "2027-11-01": "Todos los Santos",
    "2027-12-06": "Día de la Constitución Española",
    "2027-12-08": "Inmaculada Concepción",
    "2027-12-25": "Natividad del Señor",
};

/** Fecha local AAAA-MM-DD (mes 0-11, como en Date). */
export function fechaISO(year, month, day) {
    return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Nombre del festivo de esa fecha (AAAA-MM-DD) o null si es laborable. */
export function festivo(iso) {
    return FESTIVOS[iso] ?? null;
}
