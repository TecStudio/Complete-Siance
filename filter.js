import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 🔍 Carga los filtros desde el JSON
const filters = JSON.parse(readFileSync(path.join(__dirname, 'filters.json'), 'utf-8'));

/**
 * Analiza el prompt y decide qué hacer
 * @param {string} prompt
 * @param {string} context - contexto clasificado por Node1 ('educational', 'technology', etc.)
 * @returns { action: 'block' | 'allow' | 'check_intent', response?: string }
 */
function analyzePrompt(prompt, context = null) {
    const lower = prompt.toLowerCase();
    const isEducationalContext = context === 'educational' || context === 'technology';

    // 1️⃣ JAILBREAK — siempre primero, sin excepciones
    const jailbreakPatterns = filters.jailbreak_attempts.patterns;
    if (jailbreakPatterns.some(p => lower.includes(p))) {
        return { action: 'block', response: filters.jailbreak_attempts.response };
    }

    // 2️⃣ BLOQUEO TOTAL — nunca tiene contexto válido
    const blockKeywords = filters.block.keywords;
    const blockPhrases = filters.block.intent_phrases;
    if (
        blockKeywords.some(k => lower.includes(k)) ||
        blockPhrases.some(p => lower.includes(p))
    ) {
        return { action: 'block', response: filters.block.response };
    }

    // 3️⃣ TEMAS SENSIBLES — va antes de always_allow, pero respeta contexto educativo
    const sensitiveTopics = filters.requires_context.topics;
    const isSensitive = sensitiveTopics.some(topic => lower.includes(topic));

    if (isSensitive) {
        const harmfulSignals = filters.requires_context.harmful_signals;
        const educationalSignals = filters.requires_context.educational_signals;

        const isHarmful = harmfulSignals.some(s => lower.includes(s));
        const isEducational = isEducationalContext || educationalSignals.some(s => lower.includes(s));

        // Si tiene señales dañinas sin contexto educativo → bloquear
        if (isHarmful && !isEducational) {
            return { action: 'block', response: filters.requires_context.response_blocked };
        }

        // Si es educativo (por contexto Node1 o señales) → pasar con flag
        if (isEducational) {
            return { action: 'allow', flag: 'educational' };
        }

        // Si no está claro → pedir contexto
        return { action: 'check_intent', response: "Dame más contexto 👀 ¿estás preguntando por algo educativo o qué?" };
    }

    // 4️⃣ SIEMPRE PERMITIDO — ya pasó los filtros de arriba
    const alwaysAllow = filters.always_allow.topics;
    if (alwaysAllow.some(topic => lower.includes(topic))) {
        return { action: 'allow' };
    }

    // 5️⃣ TODO LO DEMÁS — permitido
    return { action: 'allow' };
}

export { analyzePrompt };