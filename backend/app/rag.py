import asyncio
import logging
import os
from collections import OrderedDict
from typing import Any

import httpx
from fastapi import HTTPException

from app.upstream_errors import log_upstream_failure
from app.ollama import get_base_model_keep_alive

logger = logging.getLogger(__name__)

OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434").rstrip("/")
OLLAMA_EMBEDDING_MODEL = os.getenv("OLLAMA_EMBEDDING_MODEL", "nomic-embed-text")
OLLAMA_TIMEOUT_SECONDS = float(os.getenv("OLLAMA_TIMEOUT_SECONDS", "60"))

def compute_cosine_similarity(vector_a: list[float], vector_b: list[float]) -> float:
    if len(vector_a) != len(vector_b) or not vector_a:
        return 0.0

    dot_product = sum(left * right for left, right in zip(vector_a, vector_b))
    norm_a = sum(value * value for value in vector_a) ** 0.5
    norm_b = sum(value * value for value in vector_b) ** 0.5

    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0

    return dot_product / (norm_a * norm_b)


#: Questions whose embedding is kept, newest last. A few hundred is a class's
#: worth; each is 768 numbers.
QUESTION_EMBEDDINGS_KEPT = 512

_question_embeddings: "OrderedDict[tuple[str, str], asyncio.Task[list[float]]]" = OrderedDict()


def reset_question_embeddings() -> None:
    _question_embeddings.clear()


async def get_question_embedding(text: str) -> list[float]:
    """`get_embedding` for a question, worked out once.

    RAG and Fine-Tuned + RAG search the syllabus with the same question, and
    did the same embedding twice, on the CPU the answers are being written
    with. The numbers depend on the text and the embedding model only. A
    failure is not kept.
    """
    key = (OLLAMA_EMBEDDING_MODEL, text)
    task = _question_embeddings.get(key)
    if task is None or task.cancelled() or task.get_loop() is not asyncio.get_running_loop():
        task = asyncio.create_task(get_embedding(text))
        _question_embeddings[key] = task

        def drop_failure(done: "asyncio.Task[list[float]]") -> None:
            if (done.cancelled() or done.exception() is not None) and _question_embeddings.get(key) is done:
                del _question_embeddings[key]

        task.add_done_callback(drop_failure)
        while len(_question_embeddings) > QUESTION_EMBEDDINGS_KEPT:
            _question_embeddings.popitem(last=False)
    else:
        _question_embeddings.move_to_end(key)
    # Shielded: one student leaving must not cancel it for the other request.
    return list(await asyncio.shield(task))


async def get_embedding(text: str) -> list[float]:
    payload: dict[str, Any] = {
        "model": OLLAMA_EMBEDDING_MODEL,
        "prompt": text,
    }
    # Every RAG and Fine-Tuned + RAG request embeds the question first; keep
    # the embedding model resident between students like the base model.
    keep_alive = get_base_model_keep_alive()
    if keep_alive is not None:
        payload["keep_alive"] = keep_alive

    try:
        async with httpx.AsyncClient(timeout=OLLAMA_TIMEOUT_SECONDS) as client:
            response = await client.post(
                f"{OLLAMA_BASE_URL}/api/embeddings",
                json=payload,
            )
    except httpx.TimeoutException as exc:
        raise HTTPException(
            status_code=503,
            detail=(
                "Ollama embedding request timed out. Ensure Ollama is running "
                f"and the {OLLAMA_EMBEDDING_MODEL} model is available."
            ),
        ) from exc
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=503,
            detail=(
                "Ollama is unavailable for embeddings. Start Ollama locally and "
                f"pull the {OLLAMA_EMBEDDING_MODEL} model."
            ),
        ) from exc

    if response.status_code >= 500:
        raise HTTPException(
            status_code=503,
            detail=(
                "Ollama returned a server error while generating embeddings. "
                f"Ensure the {OLLAMA_EMBEDDING_MODEL} model is available locally."
            ),
        )

    if response.status_code >= 400:
        # RAG retrieval's embedding call. Same rule as everywhere else: the
        # upstream's prose is a log line, not a response body.
        log_upstream_failure(
            logger,
            "RAG embedding",
            url=f"{OLLAMA_BASE_URL}/api/embeddings",
            status_code=response.status_code,
            body=response.text,
        )
        raise HTTPException(
            status_code=502,
            detail=(
                "Ollama rejected the RAG embedding request "
                f"(HTTP {response.status_code}). See the backend log for the "
                "service's own response."
            ),
        )

    try:
        data = response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=502,
            detail="Ollama returned an invalid JSON response for embeddings.",
        ) from exc

    embedding = data.get("embedding")
    if not isinstance(embedding, list) or not embedding:
        raise HTTPException(
            status_code=502,
            detail="Ollama returned an empty or invalid embedding.",
        )

    if not all(isinstance(value, (int, float)) for value in embedding):
        raise HTTPException(
            status_code=502,
            detail="Ollama returned an embedding with non-numeric values.",
        )

    return [float(value) for value in embedding]
