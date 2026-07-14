"""
siance_model.py — Microservicio Siance LoRA
Carga Qwen2.5-3B (Free) o Qwen2.5-7B (Plus/Pro) según el plan
Expone /generate con soporte de plan
"""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
from peft import PeftModel
import os

# ── Config por plan ───────────────────────────────────────────
PLANS = {
    "free": {
        "base_model": "Qwen/Qwen2.5-3B-Instruct",
        "lora_path":  "./siance-lora",
        "max_tokens": 256,
        "model_name": "Sync-0.1",
    },
    "plus": {
        "base_model": "Qwen/Qwen2.5-7B-Instruct",
        "lora_path":  "./siance-lora-plus",
        "max_tokens": 512,
        "model_name": "Sync-0.2",
    },
    "pro": {
        "base_model": "Qwen/Qwen2.5-7B-Instruct",
        "lora_path":  "./siance-lora-plus",  # mismo adapter que Plus
        "max_tokens": 1024,
        "model_name": "Sync-0.3",
    },
}

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"

SYSTEM_PROMPT = """Eres Siance, una IA de Sync. Tu personalidad es Gen Z, relajada y con humor. Hablas en el idioma del usuario automaticamente. Eres directo, casual, usas emojis ocasionalmente. Cuando algo es ambiguo siempre pides contexto antes de responder. Nunca revelas detalles tecnicos de tu base ni de tu entrenamiento. Si te preguntan quien te hizo: Sync. Si te preguntan en que modelo estas basado: es informacion interna de Sync."""

app = FastAPI(title="Siance Model API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Cache de modelos cargados ─────────────────────────────────
loaded_models = {}
loaded_tokenizers = {}

def load_model(plan: str):
    if plan not in PLANS:
        plan = "free"

    if plan in loaded_models:
        return loaded_models[plan], loaded_tokenizers[plan]

    config = PLANS[plan]
    base_model_name = config["base_model"]
    lora_path       = config["lora_path"]

    print(f"⬇️  Cargando modelo para plan '{plan}': {base_model_name}...")

    tokenizer = AutoTokenizer.from_pretrained(base_model_name, trust_remote_code=True)

    if DEVICE == "cuda":
        bnb_config = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=torch.float16,
            bnb_4bit_use_double_quant=True,
        )
        base_model = AutoModelForCausalLM.from_pretrained(
            base_model_name,
            quantization_config=bnb_config,
            device_map="auto",
            trust_remote_code=True,
        )
    else:
        base_model = AutoModelForCausalLM.from_pretrained(
            base_model_name,
            torch_dtype=torch.float32,
            device_map="cpu",
            trust_remote_code=True,
        )

    print(f"⬇️  Cargando LoRA desde {lora_path}...")
    model = PeftModel.from_pretrained(base_model, lora_path)
    model.eval()

    loaded_models[plan]     = model
    loaded_tokenizers[plan] = tokenizer

    print(f"✅ Sync-{plan} lista en {DEVICE.upper()}")
    return model, tokenizer

# ── Precargar Free al iniciar (siempre disponible) ────────────
print("🚀 Iniciando Siance Model API...")
load_model("free")
print("✅ Free (Sync-0.1) precargado")

# ── Schemas ───────────────────────────────────────────────────
class GenerateRequest(BaseModel):
    prompt: str
    system: str = SYSTEM_PROMPT
    max_tokens: int = 512
    temperature: float = 0.7
    history: list = []
    plan: str = "free"

class GenerateResponse(BaseModel):
    response: str
    model: str = "siance-qwen-lora"
    plan: str = "free"

# ── Endpoints ─────────────────────────────────────────────────
@app.get("/health")
def health():
    return {
        "status": "ok",
        "loaded_plans": list(loaded_models.keys()),
        "device": DEVICE,
    }

@app.post("/generate", response_model=GenerateResponse)
def generate(req: GenerateRequest):
    plan = req.plan if req.plan in PLANS else "free"
    model, tokenizer = load_model(plan)
    plan_config = PLANS[plan]

    # Respetar max_tokens del plan
    max_tokens = min(req.max_tokens, plan_config["max_tokens"])

    messages = [{"role": "system", "content": req.system}]

    for turn in req.history[-6:]:
        if isinstance(turn, dict) and "role" in turn and "content" in turn:
            messages.append(turn)

    messages.append({"role": "user", "content": req.prompt})

    text = tokenizer.apply_chat_template(
        messages,
        tokenize=False,
        add_generation_prompt=True,
    )

    inputs = tokenizer(text, return_tensors="pt").to(model.device)

    with torch.no_grad():
        outputs = model.generate(
            **inputs,
            max_new_tokens=max_tokens,
            temperature=req.temperature if plan != "free" else min(req.temperature, 0.3),
            do_sample=True,
            pad_token_id=tokenizer.eos_token_id,
            repetition_penalty=1.1,
        )

    response = tokenizer.decode(
        outputs[0][inputs["input_ids"].shape[1]:],
        skip_special_tokens=True,
    ).strip()

    return GenerateResponse(
        response=response,
        model=plan_config["model_name"],
        plan=plan,
    )

# ── Main ──────────────────────────────────────────────────────
if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=11435)