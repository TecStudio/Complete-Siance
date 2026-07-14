import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 🔑 Carga permisos desde el JSON
const perms = JSON.parse(readFileSync(path.join(__dirname, 'Op_permisses.json'), 'utf-8'));

/**
 * Verifica si un rol tiene permiso para una acción
 * @param {string} role - 'Sync' | 'X_Studios'
 * @param {string} action - la acción a verificar
 * @returns {boolean}
 */
function hasPermission(role, action) {
    // X Studios tiene todo
    if (role === 'X_Studios') {
        return perms.X_Studios_permisses?.All === true;
    }

    // Sync tiene permisos limitados
    const syncPerms = perms.Sync_permisses;
    if (!syncPerms) return false;

    // Verificar acción específica
    if (action in syncPerms) {
        return syncPerms[action] === true;
    }

    // Verificar dentro de objetos anidados (SeeJSONfiles, ReadProgramfiles)
    for (const key of Object.keys(syncPerms)) {
        if (typeof syncPerms[key] === 'object' && action in syncPerms[key]) {
            return syncPerms[key][action] === true;
        }
    }

    return false;
}

/**
 * Verifica si el username es el owner (X Studios)
 * @param {string} username
 * @returns {boolean}
 */
function isOwner(username) {
    const owner = perms.General_Permisses?.OPadmim;
    return username === owner || username === 'X Studios';
}

export { hasPermission, isOwner };
