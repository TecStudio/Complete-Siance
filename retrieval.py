"""
RAG Retrieval Module
Searches BOTH encrypted knowledge bases:
  - knowledge_base.json  → general KB
  - M_AWN_K.json         → structured KB with topic/context/language filters

Decrypts ONLY relevant entries on demand. Never caches decrypted content.
"""
import json
import os
import sys
sys.path.append(os.path.dirname(os.path.dirname(__file__)))
from modules.fc3 import decrypt

# ── Paths ────────────────────────────────────────────────────────────────────
_BASE = os.path.dirname(__file__)

KB_DATA  = os.path.join(_BASE, "../data/knowledge_base.json")
KB_KEYS  = os.path.join(_BASE, "../data/knowledge_base.keys")
AWN_DATA = os.path.join(_BASE, "../data/M_AWN_K.json")
AWN_KEYS = os.path.join(_BASE, "../data/M_AWN_K.keys")


# ── Loaders ──────────────────────────────────────────────────────────────────
def _load_json(path, label):
    if not os.path.exists(path):
        raise FileNotFoundError(f"{label} not found at {path}. Run generate_data.py first.")
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _load_kb():
    return _load_json(KB_DATA, "knowledge_base.json"), _load_json(KB_KEYS, "knowledge_base.keys")


def _load_awn():
    """Load M_AWN_K. Returns ([], {}) gracefully if files are missing."""
    try:
        data = _load_json(AWN_DATA, "M_AWN_K.json")
        keys = _load_json(AWN_KEYS, "M_AWN_K.keys")
        return data, keys
    except FileNotFoundError:
        return [], {}


# ── Core search ──────────────────────────────────────────────────────────────
def _score_kb_entry(entry, keywords_lower):
    """Score a knowledge_base entry (flat keyword list)."""
    entry_kws = [k.lower() for k in entry.get("keywords", [])]
    return sum(
        1 for kw in keywords_lower
        if any(kw in ek or ek in kw for ek in entry_kws)
    )


def _score_awn_entry(entry, keywords_lower, context=None, language=None):
    """
    Score an M_AWN_K entry using its richer filters.
    Applies context + language bonuses when provided.
    """
    filters = entry.get("filters", {})

    # keyword match (same logic as KB)
    entry_kws = [k.lower() for k in filters.get("keywords", [])]
    score = sum(
        1 for kw in keywords_lower
        if any(kw in ek or ek in kw for ek in entry_kws)
    )

    if score == 0:
        return 0

    # context bonus
    if context and context in filters.get("context", []):
        score += 1

    # language bonus
    if language and language in filters.get("language", []):
        score += 0.5

    # priority weight (lower number = higher priority)
    priority = entry.get("metadata", {}).get("priority", 5)
    score += max(0, (5 - priority) * 0.2)

    return score


def _decrypt_entry(entry, keys, id_field="id"):
    """Decrypt a single entry. Returns None if key is missing."""
    eid = entry.get(id_field)
    key = keys.get(eid)
    if not key:
        return None
    return decrypt(entry["encrypted_content"], key)


# ── Public API ───────────────────────────────────────────────────────────────
def search_by_keywords(
    keywords: list[str],
    max_results: int = 3,
    context: str = None,
    language: str = None,
) -> list[dict]:
    """
    Search BOTH knowledge bases by keywords.
    M_AWN_K results get context/language-aware scoring.
    Decrypts ONLY matching entries, never caches.

    Args:
        keywords:    Keywords extracted by Node2/Llama.
        max_results: Max total entries to return.
        context:     Optional pipeline context ('educational', 'general', etc.)
        language:    Optional language code ('es' or 'en').

    Returns:
        List of dicts: {id, topic, content, relevance_score, source}
    """
    keywords_lower = [k.lower() for k in keywords]
    scored = []

    # ── Search knowledge_base.json ────────────────────────────────────────────
    kb_data, kb_keys = _load_kb()
    for entry in kb_data:
        score = _score_kb_entry(entry, keywords_lower)
        if score > 0:
            scored.append((score, entry, kb_keys, "knowledge_base"))

    # ── Search M_AWN_K.json ───────────────────────────────────────────────────
    awn_data, awn_keys = _load_awn()
    for entry in awn_data:
        score = _score_awn_entry(entry, keywords_lower, context, language)
        if score > 0:
            scored.append((score, entry, awn_keys, "M_AWN_K"))

    # Sort by score descending, deduplicate by decrypted content
    scored.sort(key=lambda x: x[0], reverse=True)

    results = []
    seen_ids = set()

    for score, entry, keys, source in scored:
        if len(results) >= max_results:
            break

        eid = entry.get("id")
        if eid in seen_ids:
            continue

        decrypted = _decrypt_entry(entry, keys)
        if decrypted is None:
            continue

        # Resolve topic: flat KB uses "topic", M_AWN_K uses filters.topic
        topic = entry.get("topic") or entry.get("filters", {}).get("topic", "general")

        results.append({
            "id": eid,
            "topic": topic,
            "content": decrypted,
            "relevance_score": round(score, 2),
            "source": source,
        })
        seen_ids.add(eid)

    return results


def get_context_for_prompt(
    keywords: list[str],
    context: str = None,
    language: str = None,
) -> str:
    """
    Returns formatted context string ready to inject into the model prompt.
    Decrypted content lives only during this function call.

    Args:
        keywords: Keywords from Node2.
        context:  Pipeline context for M_AWN_K scoring bonus.
        language: Detected language for M_AWN_K scoring bonus.
    """
    results = search_by_keywords(keywords, context=context, language=language)

    if not results:
        return ""

    return "\n".join(
        f"[{r['topic'].upper()}]: {r['content']}"
        for r in results
    )


# ── CLI test ──────────────────────────────────────────────────────────────────
if __name__ == "__main__":
    import sys
    kws  = sys.argv[1:] if len(sys.argv) > 1 else ["suma", "matematica"]
    ctx  = "educational"
    lang = "es"

    print(f"Keywords: {kws}  context={ctx}  lang={lang}\n")
    results = search_by_keywords(kws, context=ctx, language=lang)

    for r in results:
        print(f"[{r['source']}] {r['id']} — {r['topic']} (score {r['relevance_score']})")
        print(f"  {r['content']}\n")