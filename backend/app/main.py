import asyncio
import logging
import os
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator

# Load backend/.env before other app modules read configuration.
from app import config as _config  # noqa: F401
from app.config import load_backend_env

load_backend_env()

from fastapi import BackgroundTasks, Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from starlette.concurrency import run_in_threadpool

from app.auth.dependencies import (
    authorize_course_access,
    current_principal,
    require_admin,
    require_course_access,
    require_course_staff,
)
from app.auth import session_touch
from app.auth.principal import Principal
from app.config import app_env, is_test_mode
from app.course_id import assert_valid_course_id
from app.course_index import prepare_course_rag_index
from app.grounded_generation import CLASSROOM_NUM_PREDICT
from app.course_model_resolution import (
    resolve_course_model_version,
    resolve_current_course_model,
)
from app.course_rag import generate_course_rag_answer
from app import answer_cache, classroom_autoprepare, classroom_preparation
from app.admin_routes import router as admin_router
from app.classroom_preparation_routes import router as classroom_preparation_router
from app.classroom_preparation_routes import student_router as instant_questions_router
from app.seed_import_routes import router as seed_import_router
from app.auth_routes import router as auth_router
from app.db_routes import router as db_router
from app.student_invite_routes import router as student_invite_router
from app.training_queue_routes import router as training_queue_router
from app.research_benchmark_routes import (
    ResearchBenchmarkBodyLimit,
    router as research_benchmark_router,
)
from app.finetuned_client import (
    check_finetuned_service_health,
    public_service_health,
    generate_finetuned_response,
)
from app.error_classification import (
    TRAINING_RUN_ACTIVE,
    ClassifiedHTTPException,
    install as install_classified_errors,
)
from app.finetuned_rag import generate_course_finetuned_rag_answer
from app.dataset_pinning import pin_dataset_for_enqueue
from app.finetuned_readiness import collect_readiness, start_readiness_monitor
from app.generation_mode import current_mode, describe as describe_generation_mode, on_mode_change
from app.generation_queue import bind_request, get_generation_queue
from app.grounded_rag import (
    BASE_TARGET,
    fine_tuned_target,
    generate_from_prompt,
    retrieve_and_prompt,
)
from app.ollama import generate_base_model_response
from app.schemas import (
    BaseModelGenerateRequest,
    EnqueueTrainingRunRequest,
    EnqueueTrainingRunResponse,
    RetryTrainingRunResponse,
    BaseModelGenerateResponse,
    FineTunedGenerateRequest,
    FineTunedGenerateResponse,
    FineTunedHealthResponse,
    FineTunedRagGenerateRequest,
    FineTunedRagGenerateResponse,
    ModelTestingGenerateRequest,
    ModelTestingGenerateResponse,
    ModelTestingPairAnswer,
    ModelTestingPairRequest,
    ModelTestingPairResponse,
    CourseChunkMetadata,
    CourseChunksResponse,
    CourseSeedListResponse,
    FactAllocationCappedFact,
    FactAllocationItem,
    FactAllocationRankingItem,
    FactAllocationRequest,
    FactAllocationResponse,
    FactAllocationSkippedFact,
    FactAllocationSummary,
    FactInventoryBuildingResponse,
    FactInventoryItem,
    FactInventoryRequest,
    FactInventoryResponse,
    GeneratedSeedExample,
    ApprovedExportStatusResponse,
    PrepareTrainingSplitRequest,
    PrepareTrainingSplitResponse,
    RagGenerateRequest,
    RagGenerateResponse,
    RagGenerateSource,
    RagRetrieveResult,
    SeedExportApprovedRequest,
    SeedExportApprovedResponse,
    SeedGenerateRequest,
    SeedGenerateResponse,
    SeedQualityCheckRequest,
    SeedQualityCheckResponse,
    SeedReviewRecord,
    SeedReviewRequest,
    SeedReviewResponse,
    StarterSeedGenerateRequest,
    StarterSeedGenerateResponse,
    StarterSeedPersistence,
    StarterSeedProgress,
    StarterSeedTopUpRequest,
    StarterGenerationStatusResponse,
    SyllabusTextResponse,
    SyllabusUploadResponse,
    TrainingLaunchCapabilityResponse,
    TrainingLaunchRequest,
    TrainingLaunchResponse,
)
from app.db import db_connection, translate_db_errors
from app.db_courses import course_exists
from app.db_seeds import list_seeds, review_seed
from app.db_model_requests import update_model_request
from app.db_training_runs import (
    ActiveTrainingRunError,
    enqueue_training_run,
    find_active_training_run,
)
from app.training_retry import RetryNotEligibleError, retry_training_run
from app.starter_status import reconcile_starter_seed_generation
from app.seed_dataset_quality import inspect_seed_dataset
from app.provenance_privacy import public_training_run
from app.export_privacy import (
    public_export_status,
    public_export_summary,
    public_message,
    public_snapshot_ref,
)
from app.seed_export import FinetuneJsonlValidationError, export_approved_seeds
from app.seed_split import (
    DEFAULT_SPLIT_SEED,
    TrainingSplitError,
    approved_export_status,
    prepare_training_split,
)
from app.seed_review import REVIEW_STATUSES, resolve_review_status
from app.seed_allocation import allocate_slots
from app.seed_generation import generate_seeds_from_chunk, generate_starter_seeds_for_course
from app import db_admin_actions, db_courses
from app.fact_inventory_cache import (
    fact_inventory_build_status,
    load_or_build_fact_inventory,
    peek_fact_inventory,
    start_fact_inventory_build,
    take_fact_inventory_build_error,
)
from app.ollama_coordination import (
    get_starter_job_status,
    starter_job_slot,
)
from app.starter_jobs import (
    run_auto_starter_seed_generation,
    try_queue_starter_seed_generation,
)
from app.storage import get_course_artifact_storage
from app.student_visibility import seeds_for_participant
from app.syllabus_extract import extract_clean_syllabus_text
from app.syllabus_upload import SyllabusUploadError, validate_syllabus_upload
from app.training_launch import (
    LaunchDisabledError,
    LaunchExecutionError,
    LaunchValidationError,
    describe_capability,
    launch_training,
)

logger = logging.getLogger(__name__)

# The interactive API documentation describes every route, guarded or not, so
# it is served only where a developer is looking at it: under pytest, and when
# APP_ENV names a development environment. On the VM (APP_ENV unset or
# `production`) the three documentation paths do not exist.
DOCS_ENABLED = is_test_mode() or app_env() in {"development", "dev", "local"}



@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Background work that lives as long as the process does.

    The fine-tuned readiness monitor (`finetuned_readiness`), which writes a
    journal WARNING when a course's activated version stops being servable. It
    does not start under tests, without a database, or when
    `FINETUNED_READINESS_CHECK_SECONDS=0`.

    Automatic classroom preparation (`classroom_autoprepare`): a check every
    few minutes that, during the night-time preparation hours, prepares each
    course's approved questions. Same conditions as the readiness monitor, and
    it does nothing unless the answer cache is on. On shutdown a run in
    progress is ended, so its status row says it was interrupted rather than
    claiming to be running.
    """
    monitor = start_readiness_monitor()
    auto_prepare = classroom_autoprepare.start_auto_prepare_monitor()
    try:
        yield
    finally:
        if auto_prepare is not None:
            auto_prepare.cancel()
            try:
                await auto_prepare
            except (asyncio.CancelledError, Exception):  # noqa: BLE001 - shutdown must not fail
                pass
        await classroom_preparation.shutdown()
        # Session activity noted by the last requests; bounded, never blocks shutdown for long.
        await run_in_threadpool(session_touch.flush, 2.0)
        if monitor is not None:
            monitor.cancel()
            try:
                await monitor
            except (asyncio.CancelledError, Exception):  # noqa: BLE001 - shutdown must not fail
                pass


app = FastAPI(
    title="Syllabus Model Lab Backend",
    docs_url="/docs" if DOCS_ENABLED else None,
    redoc_url="/redoc" if DOCS_ENABLED else None,
    openapi_url="/openapi.json" if DOCS_ENABLED else None,
    lifespan=lifespan,
)

# Failures a browser must tell apart answer with `{"detail": {"code", "message"}}`;
# see app/error_classification.py.
install_classified_errors(app)

CORS_ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173",
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# The CSS 360 research benchmark's request-size cap, enforced from the headers
# before a body is read, and the same 404 as an unmounted path while the
# feature is off. Applies to `/api/research/css360/benchmark/*` and nothing
# else; see app/research_benchmark_routes.py.
app.add_middleware(ResearchBenchmarkBodyLimit)

# The application's persistence routes. PostgreSQL is the system of record for
# everything the browser reads or writes, and these are what it talks to.
# Importing the router does not open a connection — an unset DATABASE_URL only
# surfaces when an /api/db route is actually called.
app.include_router(db_router)

# The queue the Tillicum runner claims work from. Separate router because it
# has a different caller and a different credential: a shared worker token
# rather than the browser's ordinary access. See training_queue_routes.
app.include_router(training_queue_router)

# Sessions: sign-in for professors and administrators, classroom-code join for
# anonymous students, invitation acceptance. The only routes that create a
# principal; every other router consumes one. See app/auth_routes.py.
app.include_router(auth_router)

# Administration (people, roles, memberships, privileged invitations, audit)
# and per-course classroom codes. Admin-only and course-staff-only
# respectively; see app/admin_routes.py and app/student_invite_routes.py.
app.include_router(admin_router)
app.include_router(student_invite_router)

# Classroom preparation: course staff select existing course questions and
# prepare the four approaches' real answers before class. See
# app/classroom_preparation.py and app/classroom_preparation_routes.py.
app.include_router(classroom_preparation_router)
app.include_router(instant_questions_router)
app.include_router(seed_import_router)

# The CSS 360 controlled benchmark: a bearer-token research route that answers
# one question with the base model and the fixed experiment adapters through
# the benchmark-only inference service. 404 unless explicitly enabled and
# configured; no cookie, session or database is involved. See
# app/research_benchmark_routes.py.
app.include_router(research_benchmark_router)


# Inference and health endpoints are served under BOTH their original paths
# and an /api-prefixed alias.
#
# The deployed Nginx forwards only `location /api/` to uvicorn, so a route
# mounted at the root — `/health`, `/rag/generate` — is unreachable from a
# browser no matter what the frontend composes: `/health` hits the SPA, and
# `/api/health` did not exist. The alias is the smallest fix that does not
# require touching Nginx or the deployed VITE_API_BASE_URL.
#
# The original paths stay. Systemd health checks, the fine-tuned tunnel helper,
# and local `curl localhost:8001/health` all use them, and this backend is
# reachable directly on the VM as well as through the proxy.
@app.get("/api/health")
@app.get("/health")
def health() -> dict[str, str]:
    return {
        "status": "ok",
        "service": "syllabus-model-lab-backend",
    }


@app.post("/api/base-model/generate", response_model=BaseModelGenerateResponse)
@app.post("/base-model/generate", response_model=BaseModelGenerateResponse)
async def generate_base_model(
    request: BaseModelGenerateRequest,
    http_request: Request,
    principal: Principal = Depends(current_principal),
) -> BaseModelGenerateResponse:
    bind_request(http_request)
    question = request.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question must not be empty.")

    try:
        safe_course_id = assert_valid_course_id(request.course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    # The course comes from the body here, so the path guards cannot apply;
    # the same rule is enforced explicitly before any model is asked anything.
    authorize_course_access(principal, safe_course_id)

    return await answer_cache.serve("base", safe_course_id, question)


# The four classroom pipelines, one per approach, as `(course_id, question,
# top_k) -> response`. Each is exactly what its route did inline: the routes
# reach them through `answer_cache.serve`, which with `ANSWER_CACHE_ENABLED`
# off calls the pipeline and nothing else, and classroom preparation
# (`app.classroom_preparation`) generates through the same four, so a prepared
# answer is the answer a student's own request would have produced.


async def _base_answer(course_id: str, question: str, top_k: int) -> BaseModelGenerateResponse:
    # courseId is validated for route isolation but unused by the base model itself.
    result = await generate_base_model_response(question)
    return BaseModelGenerateResponse(
        answer=result["answer"],
        model=result["model"],
        responseType=result["response_type"],
        courseId=course_id,
    )


async def _fine_tuned_answer(course_id: str, question: str, top_k: int) -> FineTunedGenerateResponse:
    # The course's own model, resolved from PostgreSQL before the cluster is
    # asked anything. This is what makes a fine-tuned answer attributable: the
    # version travels with the request and comes back on the response, and the
    # client refuses a response that names a different course.
    resolved = resolve_current_course_model(course_id)
    # Classroom profile: the bare question, as the adapter was trained, with
    # the classroom output cap and no added instruction.
    result = await generate_finetuned_response(
        question,
        course_id=course_id,
        model_version=resolved["version"],
        max_new_tokens=CLASSROOM_NUM_PREDICT,
    )
    return FineTunedGenerateResponse(
        answer=result["answer"],
        model=result["model"],
        responseType=result["response_type"],
        courseId=course_id,
        modelVersion=result.get("model_version") or resolved["version"],
        adapterLoaded=result["adapter_loaded"],
        generationSeconds=result["generation_seconds"],
        engine=result.get("engine"),
    )


async def _rag_answer(course_id: str, question: str, top_k: int) -> RagGenerateResponse:
    result = await generate_course_rag_answer(
        course_id=course_id,
        question=question,
        top_k=top_k,
        concise=True,
    )
    return RagGenerateResponse(
        courseId=result["courseId"],
        answer=result["answer"],
        model=result["model"],
        sources=[RagGenerateSource(**source) for source in result["sources"]],
        retrievedChunks=[
            RagRetrieveResult(**chunk) for chunk in result["retrievedChunks"]
        ],
        responseType=result["responseType"],
    )


async def _fine_tuned_rag_answer(course_id: str, question: str, top_k: int) -> FineTunedRagGenerateResponse:
    result = await generate_course_finetuned_rag_answer(
        course_id=course_id,
        question=question,
        top_k=top_k,
        concise=True,
    )
    return FineTunedRagGenerateResponse(
        courseId=result["courseId"],
        answer=result["answer"],
        model=result["model"],
        sources=[RagGenerateSource(**source) for source in result["sources"]],
        retrievedChunks=[
            RagRetrieveResult(**chunk) for chunk in result["retrievedChunks"]
        ],
        responseType=result["responseType"],
        modelVersion=result.get("modelVersion"),
        adapterLoaded=result["adapterLoaded"],
        generationSeconds=result["generationSeconds"],
        engine=result.get("engine"),
    )


answer_cache.register_pipeline("base", _base_answer, BaseModelGenerateResponse)
answer_cache.register_pipeline("rag", _rag_answer, RagGenerateResponse)
answer_cache.register_pipeline("fineTuned", _fine_tuned_answer, FineTunedGenerateResponse)
answer_cache.register_pipeline("fineTunedRag", _fine_tuned_rag_answer, FineTunedRagGenerateResponse)


@app.get("/api/fine-tuned/health", response_model=FineTunedHealthResponse)
@app.get("/fine-tuned/health", response_model=FineTunedHealthResponse)
async def fine_tuned_health(principal: Principal = Depends(require_admin)) -> FineTunedHealthResponse:
    # The probe keeps the exact hostname, port and tunnel URL — this route does
    # not hand them to a browser. See `finetuned_client.public_service_health`.
    result = public_service_health(await check_finetuned_service_health())
    return FineTunedHealthResponse(
        status=result["status"],
        model=result.get("model"),
        adapterLoaded=result.get("adapterLoaded"),
        courses=result.get("courses") or [],
        secondsRemaining=result.get("secondsRemaining"),
    )


@app.get("/api/admin/generation-queue")
def generation_queue_status(principal: Principal = Depends(require_admin)) -> dict[str, Any]:
    """The generation queue right now: limits, active, waiting, refusals so far.

    Counts only, nothing about any request. For an administrator watching a
    class and for `scripts/classroom_load_test.py`, which samples it.
    """
    return get_generation_queue().snapshot()


# A different engine has a different speed: the queue's wait estimate starts
# over when the mode changes, rather than refusing GPU requests on CPU timings.
on_mode_change(lambda _old, _new: get_generation_queue().reset_estimate())


@app.get("/api/admin/model-readiness")
async def model_readiness(principal: Principal = Depends(require_admin)) -> dict[str, Any]:
    """Every course's activated version against what the fine-tuned service serves.

    Admin → Overview reads this; the same assessment runs in the background
    and writes to the journal when it changes (`finetuned_readiness`).
    """
    return await collect_readiness()


@app.get("/api/admin/generation-mode")
def generation_mode_status(principal: Principal = Depends(require_admin)) -> dict[str, Any]:
    """Which mode this backend is generating in, and where each condition goes.

    Read from the same file, with the same rules, the generate routes use, so
    this is what the next request will do. `scripts/classroom_gpu_mode.sh`
    checks it after every switch.
    """
    from app.finetuned_client import get_finetuned_service_url
    from app.ollama import OLLAMA_BASE_URL, OLLAMA_MODEL

    return describe_generation_mode(
        current_mode(),
        ollama_url=OLLAMA_BASE_URL,
        ollama_model=OLLAMA_MODEL,
        finetuned_url=get_finetuned_service_url(),
    )


@app.post("/api/fine-tuned/generate", response_model=FineTunedGenerateResponse)
@app.post("/fine-tuned/generate", response_model=FineTunedGenerateResponse)
async def generate_fine_tuned(
    request: FineTunedGenerateRequest,
    http_request: Request,
    principal: Principal = Depends(current_principal),
) -> FineTunedGenerateResponse:
    bind_request(http_request)
    question = request.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question must not be empty.")

    try:
        safe_course_id = assert_valid_course_id(request.course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    authorize_course_access(principal, safe_course_id)

    return await answer_cache.serve("fineTuned", safe_course_id, question)


@app.post("/api/rag/generate", response_model=RagGenerateResponse)
@app.post("/rag/generate", response_model=RagGenerateResponse)
async def generate_rag_response(
    request: RagGenerateRequest,
    http_request: Request,
    principal: Principal = Depends(current_principal),
) -> RagGenerateResponse:
    bind_request(http_request)
    question = request.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question must not be empty.")

    try:
        safe_course_id = assert_valid_course_id(request.course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    authorize_course_access(principal, safe_course_id)

    return await answer_cache.serve("rag", safe_course_id, question, top_k=request.top_k)


@app.post("/api/fine-tuned-rag/generate", response_model=FineTunedRagGenerateResponse)
@app.post("/fine-tuned-rag/generate", response_model=FineTunedRagGenerateResponse)
async def generate_fine_tuned_rag(
    request: FineTunedRagGenerateRequest,
    http_request: Request,
    principal: Principal = Depends(current_principal),
) -> FineTunedRagGenerateResponse:
    bind_request(http_request)
    question = request.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question must not be empty.")

    try:
        safe_course_id = assert_valid_course_id(request.course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    authorize_course_access(principal, safe_course_id)

    return await answer_cache.serve(
        "fineTunedRag", safe_course_id, question, top_k=request.top_k
    )


@app.post("/api/model-testing/generate", response_model=ModelTestingGenerateResponse)
async def generate_model_testing_answer(
    request: ModelTestingGenerateRequest,
    principal: Principal = Depends(require_admin),
) -> ModelTestingGenerateResponse:
    """An administrator's answer from an explicitly chosen model version.

    The comparison the classroom routes cannot make. Those resolve the course's
    version from the registry, deliberately, and nothing a caller sends can
    move them off it — a `modelVersion` in their body is not read. Here the
    version is the request's, checked against the same registry by
    `resolve_course_model_version` (registered for this course, `ready`; being
    current or published is not required, which is the point), and then sent
    down the same client the classroom routes use, which refuses an answer from
    any other version. Retrieval, prompting and generation are the production
    functions unmodified, so an answer here is what a student would have
    received had this version been the course's.

    Nothing is written: not `current_version`, not `deployment`, not an
    evaluation. Administrator-only, mounted under `/api` only, and not an
    alias of the classroom routes.
    """
    question = request.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question must not be empty.")

    try:
        safe_course_id = assert_valid_course_id(request.course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    mode = request.mode
    if mode == "rag":
        if request.model_version is not None:
            raise HTTPException(
                status_code=422,
                detail=(
                    "RAG answers from the base model and has no model version "
                    'to select; omit modelVersion for mode "rag".'
                ),
            )
        result = await generate_course_rag_answer(
            course_id=safe_course_id,
            question=question,
            top_k=request.top_k,
        )
        return ModelTestingGenerateResponse(
            courseId=result["courseId"],
            mode=mode,
            modelVersion=None,
            answer=result["answer"],
            model=result["model"],
            responseType=result["responseType"],
            sources=[RagGenerateSource(**source) for source in result["sources"]],
            retrievedChunks=[
                RagRetrieveResult(**chunk) for chunk in result["retrievedChunks"]
            ],
        )

    if request.model_version is None:
        raise HTTPException(
            status_code=422,
            detail=(
                f'modelVersion is required for mode "{mode}": name the '
                "registered version to test, e.g. v2."
            ),
        )

    if mode == "fineTunedRag":
        result = await generate_course_finetuned_rag_answer(
            course_id=safe_course_id,
            question=question,
            top_k=request.top_k,
            model_version=request.model_version,
        )
        return ModelTestingGenerateResponse(
            courseId=result["courseId"],
            mode=mode,
            modelVersion=result.get("modelVersion"),
            answer=result["answer"],
            model=result["model"],
            responseType=result["responseType"],
            adapterLoaded=result["adapterLoaded"],
            generationSeconds=result["generationSeconds"],
            sources=[RagGenerateSource(**source) for source in result["sources"]],
            retrievedChunks=[
                RagRetrieveResult(**chunk) for chunk in result["retrievedChunks"]
            ],
        )

    # Fine-Tuned: the same two steps the classroom route takes, with the
    # requested version in place of the resolved one.
    resolved = resolve_course_model_version(safe_course_id, request.model_version)
    result = await generate_finetuned_response(
        question,
        course_id=safe_course_id,
        model_version=resolved["version"],
    )
    return ModelTestingGenerateResponse(
        courseId=safe_course_id,
        mode=mode,
        modelVersion=result.get("model_version") or resolved["version"],
        answer=result["answer"],
        model=result["model"],
        responseType=result["response_type"],
        adapterLoaded=result["adapter_loaded"],
        generationSeconds=result["generation_seconds"],
    )


@app.post("/api/model-testing/pair", response_model=ModelTestingPairResponse)
async def generate_model_testing_pair(
    request: ModelTestingPairRequest,
    principal: Principal = Depends(require_admin),
) -> ModelTestingPairResponse:
    """RAG and Fine-Tuned + RAG from one retrieval and one prompt.

    The clean form of the main comparison. `retrieve_and_prompt` runs once;
    `generate_from_prompt` answers the resulting text with the base model and
    then with the named version. The two answers therefore share the chunks,
    the prompt, the call shape and the decoding options, and differ in the
    weights alone. The prompt is returned so a benchmark can record exactly
    what both models saw. Administrator-only; nothing is written.
    """
    try:
        safe_course_id = assert_valid_course_id(request.course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    prepared = await retrieve_and_prompt(
        safe_course_id, request.question, top_k=request.top_k
    )
    base_answer = await generate_from_prompt(
        prepared["prompt"], course_id=safe_course_id, target=BASE_TARGET
    )
    fine_tuned_answer = await generate_from_prompt(
        prepared["prompt"],
        course_id=safe_course_id,
        target=fine_tuned_target(request.model_version),
    )
    return ModelTestingPairResponse(
        courseId=safe_course_id,
        modelVersion=request.model_version,
        question=prepared["question"],
        prompt=prepared["prompt"],
        sources=[RagGenerateSource(**source) for source in prepared["sources"]],
        retrievedChunks=[
            RagRetrieveResult(**chunk) for chunk in prepared["retrievedChunks"]
        ],
        rag=ModelTestingPairAnswer(**base_answer),
        fineTunedRag=ModelTestingPairAnswer(**fine_tuned_answer),
    )


#: Run states in which a worker holds, is copying, or has copied the prepared
#: files. Re-preparing under one of these would change the data mid-flight.
RUN_STATES_HOLDING_DATASET = frozenset({"claimed", "submitted", "training"})


def _refuse_while_training_run_active(course_id: str) -> None:
    """Export and split rewrite the files a run in progress is using.

    Audit finding B10. A run that is claimed, submitted or training has a
    worker reading (or has read) the prepared files; re-preparing underneath it
    would change the data mid-flight, so preparation waits until it finishes
    or is retired with Retry.

    A run that is merely `queued` does not block preparation. It is pinned to
    the digest it was queued with, so re-preparing makes it stale rather than
    silently retargeted: the worker refuses it (`dataset_changed`), and a
    stale queued run may be retried, which queues a replacement for the new
    data. Blocking here instead would freeze a course's data for as long as
    the queue goes unserved, with no way out but waiting.
    """
    with translate_db_errors("checking the training queue"):
        with db_connection() as connection:
            active = find_active_training_run(connection, course_id)
    if active is None or active.get("state") not in RUN_STATES_HOLDING_DATASET:
        return
    raise ClassifiedHTTPException(
        status_code=409,
        code=TRAINING_RUN_ACTIVE,
        message=(
            f'Training run "{active.get("runId")}" for this course is {active.get("state")}: '
            "a worker is using the prepared training data, so it cannot be "
            "re-exported or re-split until the run finishes or is retired."
        ),
        extra={"runId": active.get("runId"), "state": active.get("state")},
    )


def _syllabus_course_exists(course_id: str) -> bool:
    with translate_db_errors("checking the course"):
        with db_connection() as connection:
            return db_courses.course_exists(connection, course_id)


def _record_syllabus_state(course_id: str, patch: dict[str, Any]) -> None:
    with translate_db_errors("recording the syllabus"):
        with db_connection() as connection:
            db_courses.update_course(connection, course_id, patch)


def _record_syllabus_failure(course_id: str) -> None:
    """Best effort: the failure being reported matters more than this write."""
    try:
        _record_syllabus_state(course_id, {"syllabusStatus": "index_failed", "chunkCount": 0})
    except Exception:  # noqa: BLE001 - never mask the upload's own error
        logger.warning("Could not record a failed syllabus upload for %s", course_id)


@app.post(
    "/api/courses/{course_id}/syllabus",
    response_model=SyllabusUploadResponse,
    status_code=201,
)
async def upload_course_syllabus(
    course_id: str,
    background_tasks: BackgroundTasks,
    syllabus_file: UploadFile = File(...),
    principal: Principal = Depends(require_course_staff),
) -> SyllabusUploadResponse:
    """Upload a course's first syllabus, retry a failed one, or replace it.

    One route for all three, and nothing is written until the file has been
    extracted, chunked and embedded. So a failure leaves the course as it was:
    a replacement that fails keeps the previous syllabus and index serving, and
    a first upload that fails leaves a course the professor retries into rather
    than one they have to recreate. The course record is written here too, so
    its syllabus status can never disagree with what is on disk because a
    browser closed between two requests.
    """
    storage = get_course_artifact_storage()

    try:
        validated = await validate_syllabus_upload(course_id, syllabus_file)
    except SyllabusUploadError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    finally:
        await syllabus_file.close()

    if not _syllabus_course_exists(validated.course_id):
        raise HTTPException(
            status_code=404, detail=f'Course "{validated.course_id}" was not found.'
        )
    replacing = storage.index_exists(validated.course_id)

    try:
        extracted_text = extract_clean_syllabus_text(validated)
        index_data = await prepare_course_rag_index(
            course_id=validated.course_id,
            source_file=validated.original_filename,
            syllabus_text=extracted_text,
        )
        storage.commit_syllabus(
            validated.course_id,
            syllabus_type=validated.syllabus_type,
            content=validated.content,
            extracted_text=extracted_text,
            index_data=index_data,
        )
    except SyllabusUploadError as exc:
        if not replacing:
            _record_syllabus_failure(validated.course_id)
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    except Exception as exc:  # noqa: BLE001 - map unexpected storage failures to HTTP 500
        if not replacing:
            _record_syllabus_failure(validated.course_id)
        raise HTTPException(
            status_code=500,
            detail="Could not save, extract, or index the syllabus file.",
        ) from exc

    chunk_count = int(index_data["chunkCount"])
    _record_syllabus_state(
        validated.course_id,
        {
            "syllabusStatus": "indexed",
            "syllabusFileName": validated.original_filename,
            "syllabusType": validated.syllabus_type,
            "chunkCount": chunk_count,
        },
    )

    # Starter examples come from a course's first syllabus. A replacement
    # keeps the examples it has; an administrator can generate more.
    queue_result: dict[str, Any] = {"status": None}
    if not replacing:
        queue_result = await try_queue_starter_seed_generation(validated.course_id)
        if queue_result.get("queued"):
            background_tasks.add_task(
                run_auto_starter_seed_generation,
                validated.course_id,
            )

    return SyllabusUploadResponse(
        courseId=validated.course_id,
        syllabusFileName=validated.original_filename,
        syllabusType=validated.syllabus_type,
        syllabusStatus="indexed",
        fileSize=validated.file_size,
        characterCount=len(extracted_text),
        chunkCount=chunk_count,
        replaced=replacing,
        starterSeedGenerationStatus=queue_result.get("status"),
    )


SYLLABUS_MEDIA_TYPES = {"pdf": "application/pdf", "txt": "text/plain; charset=utf-8"}


def _syllabus_download_name(course_id: str, syllabus_type: str) -> str:
    """The name the professor uploaded, when the course row still has it."""
    try:
        with translate_db_errors("reading course metadata"):
            with db_connection() as connection:
                course = db_courses.get_course(connection, course_id)
    except HTTPException:
        course = None
    name = ((course or {}).get("metadata") or {}).get("syllabusFileName")
    if isinstance(name, str) and name.strip() and name.lower().endswith(f".{syllabus_type}"):
        return name.strip()
    return f"syllabus.{syllabus_type}"


@app.api_route("/api/courses/{course_id}/syllabus/file", methods=["GET", "HEAD"])
def get_course_syllabus_file(
    course_id: str,
    download: bool = False,
    principal: Principal = Depends(require_course_staff),
) -> FileResponse:
    """The syllabus file exactly as it was uploaded, for the course's staff.

    Inline by default so a PDF opens in the browser's viewer; `?download=1`
    asks for a download. HEAD answers the same question without the bytes,
    which is how the syllabus page learns whether there is a file to offer:
    courses whose syllabus predates stored originals have only the extracted
    text, and get a 404 the page explains.
    """
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    storage = get_course_artifact_storage()
    for syllabus_type, media_type in SYLLABUS_MEDIA_TYPES.items():
        path = storage.original_syllabus_path(safe_course_id, syllabus_type)
        if path.is_file():
            return FileResponse(
                path,
                media_type=media_type,
                filename=_syllabus_download_name(safe_course_id, syllabus_type),
                content_disposition_type="attachment" if download else "inline",
                headers={
                    "X-Content-Type-Options": "nosniff",
                    "Cache-Control": "private, no-store",
                },
            )
    raise HTTPException(
        status_code=404,
        detail="The original syllabus file is not stored for this course.",
    )


@app.get(
    "/api/courses/{course_id}/syllabus/text",
    response_model=SyllabusTextResponse,
)
def get_course_syllabus_text(course_id: str, principal: Principal = Depends(require_course_access)) -> SyllabusTextResponse:
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    storage = get_course_artifact_storage()
    text = storage.load_extracted_text(safe_course_id)
    if text is None:
        raise HTTPException(
            status_code=404,
            detail="Extracted syllabus text was not found for this course.",
        )

    return SyllabusTextResponse(
        courseId=safe_course_id,
        text=text,
        characterCount=len(text),
    )


@app.get(
    "/api/courses/{course_id}/chunks",
    response_model=CourseChunksResponse,
)
def get_course_chunks(course_id: str, principal: Principal = Depends(require_admin)) -> CourseChunksResponse:
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    storage = get_course_artifact_storage()
    index_data = storage.load_index(safe_course_id)
    if index_data is None:
        raise HTTPException(
            status_code=404,
            detail="Course syllabus index was not found.",
        )

    chunks = [
        CourseChunkMetadata(
            chunkId=chunk["chunkId"],
            sectionTitle=chunk["sectionTitle"],
            text=chunk["text"],
            order=chunk["order"],
            documentTitle=chunk.get("documentTitle"),
            headingPath=chunk.get("headingPath"),
            startOffset=chunk.get("startOffset"),
            endOffset=chunk.get("endOffset"),
        )
        for chunk in index_data.get("chunks", [])
    ]

    return CourseChunksResponse(
        courseId=safe_course_id,
        chunkCount=len(chunks),
        chunks=chunks,
        indexVersion=index_data.get("indexVersion"),
        documentTitle=index_data.get("documentTitle"),
    )


@app.post(
    "/api/courses/{course_id}/seeds/generate",
    response_model=SeedGenerateResponse,
)
async def generate_course_seeds(
    course_id: str,
    request: SeedGenerateRequest,
    principal: Principal = Depends(require_admin),
) -> SeedGenerateResponse:
    """Temporary endpoint for testing AI seed generation from one chunk.

    Does not persist seeds or trigger course creation.
    """
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    result = await generate_seeds_from_chunk(
        course_id=safe_course_id,
        chunk_id=request.chunk_id,
        count=request.count,
    )

    return SeedGenerateResponse(
        courseId=result["courseId"],
        chunkId=result["chunkId"],
        model=result["model"],
        count=result["count"],
        seeds=[GeneratedSeedExample(**seed) for seed in result["seeds"]],
    )


@app.get(
    "/api/starter-generation/status",
    response_model=StarterGenerationStatusResponse,
)
async def starter_generation_status(principal: Principal = Depends(require_admin)) -> StarterGenerationStatusResponse:
    """Read-only process-local status of the in-flight starter seed job."""
    status = get_starter_job_status()
    return StarterGenerationStatusResponse(
        active=bool(status["active"]),
        courseId=status["courseId"],
        operation=status["operation"],
        startedAt=status["startedAt"],
    )


@app.post(
    "/api/courses/{course_id}/seeds/generate-starter",
    response_model=StarterSeedGenerateResponse,
)
async def generate_course_starter_seeds(
    course_id: str,
    request: StarterSeedGenerateRequest,
    principal: Principal = Depends(require_admin),
) -> StarterSeedGenerateResponse:
    """Temporary endpoint for course-level starter seed generation.

    Set save=true to persist accepted validated seeds.
    Does not trigger course creation.
    """
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    operation = "top_up" if request.top_up else "manual"
    async with starter_job_slot(safe_course_id, operation):
        result = await generate_starter_seeds_for_course(
            course_id=safe_course_id,
            target_count=request.target_count,
            save=request.save,
            force_refresh=request.force_refresh,
            top_up=request.top_up,
        )

    # This route persisted seeds and, until now, left starterSeedGeneration
    # describing whichever earlier run wrote it. Reconciliation derives the
    # record from the course's real seed count instead. Best-effort: a status
    # write that fails must not fail a request whose seeds are already saved.
    if request.save:
        await reconcile_starter_seed_generation(
            safe_course_id,
            target_count=result["targetCount"],
        )

    persistence = None
    if result.get("persistence") is not None:
        persistence = StarterSeedPersistence(**result["persistence"])

    return StarterSeedGenerateResponse(
        courseId=result["courseId"],
        model=result["model"],
        targetCount=result["targetCount"],
        seeds=[GeneratedSeedExample(**seed) for seed in result["seeds"]],
        progress=StarterSeedProgress(**result["progress"]),
        persistence=persistence,
        localSnapshotPath=public_snapshot_ref(result.get("localSnapshotPath")),
    )


@app.post(
    "/api/courses/{course_id}/seeds/top-up",
    response_model=StarterSeedGenerateResponse,
)
async def top_up_course_starter_seeds(
    course_id: str,
    request: StarterSeedTopUpRequest | None = None,
    principal: Principal = Depends(require_admin),
) -> StarterSeedGenerateResponse:
    """Fill the gap to targetCount without regenerating the course's seeds.

    Reads the course's stored seeds, computes missingCount, generates only that
    many new accepted seeds, dedupes against existing questions, and saves only
    the new ones when save=true (default).
    """
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    body = request or StarterSeedTopUpRequest()
    async with starter_job_slot(safe_course_id, "top_up"):
        result = await generate_starter_seeds_for_course(
            course_id=safe_course_id,
            target_count=body.target_count,
            save=body.save,
            force_refresh=body.force_refresh,
            top_up=True,
        )

    # The gap this route just closed is exactly what went unrecorded before: a
    # course topped up to its target kept reporting the first run's shortfall.
    if body.save:
        await reconcile_starter_seed_generation(
            safe_course_id,
            target_count=result["targetCount"],
        )

    persistence = None
    if result.get("persistence") is not None:
        persistence = StarterSeedPersistence(**result["persistence"])

    return StarterSeedGenerateResponse(
        courseId=result["courseId"],
        model=result["model"],
        targetCount=result["targetCount"],
        seeds=[GeneratedSeedExample(**seed) for seed in result["seeds"]],
        progress=StarterSeedProgress(**result["progress"]),
        persistence=persistence,
        localSnapshotPath=public_snapshot_ref(result.get("localSnapshotPath")),
    )


@app.post(
    "/api/courses/{course_id}/training-runs",
    response_model=EnqueueTrainingRunResponse,
    status_code=201,
)
def enqueue_course_training_run(
    course_id: str,
    request: EnqueueTrainingRunRequest,
    principal: Principal = Depends(require_admin),
) -> EnqueueTrainingRunResponse:
    """Queue one training run in PostgreSQL.

    One write, one transaction, one store. The run is durable and visible to
    the admin queue the instant this returns 201 — which is the property the
    previous two-store version could not offer: it wrote the queue first and
    mirrored afterwards, so a professor could click Queue training, get a
    success, reload the page that reads PostgreSQL, and find nothing there.

    The duplicate guard is a conditional INSERT inside the same transaction
    (see `db_training_runs.enqueue_training_run`), so two admins clicking at the
    same moment cannot both win: the loser's INSERT matches no rows and it gets
    a 409. That is also what makes a retry safe — a second attempt after a
    timeout is refused rather than queueing the same work twice.
    """
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # The run is pinned to the prepared files as they are now (audit B10): the
    # same check and the same refusals as the `/api/db` twin.
    dataset_sha256 = pin_dataset_for_enqueue(
        safe_course_id,
        dataset_ref=request.dataset_ref,
        train_examples=request.train_examples,
        validation_examples=request.validation_examples,
    )

    def work(connection):
        if not course_exists(connection, safe_course_id):
            raise HTTPException(
                status_code=404, detail=f'Course "{safe_course_id}" was not found.'
            )
        created = enqueue_training_run(
            connection,
            safe_course_id,
            mode=request.mode,
            dataset_ref=request.dataset_ref,
            approved_example_count=request.approved_example_count,
            train_examples=request.train_examples,
            validation_examples=request.validation_examples,
            dataset_sha256=dataset_sha256,
        )
        # In the same transaction. The browser writes this pointer too, but when
        # that second call failed the run trained and its reports were refused
        # as superseded, so a finished job was never registered.
        update_model_request(connection, safe_course_id, {"currentRunId": created["runId"]})
        return created

    try:
        with translate_db_errors("queueing a training run"):
            with db_connection() as connection:
                created = work(connection)
    except ActiveTrainingRunError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    # Same browser-safe view the `/api/db` training-run routes return: no
    # operator account on the claim, no cluster directory in the completion.
    return EnqueueTrainingRunResponse(
        courseId=safe_course_id,
        runId=created["runId"],
        run=public_training_run(created),
    )


@app.post(
    "/api/courses/{course_id}/training-runs/retry",
    response_model=RetryTrainingRunResponse,
    status_code=201,
)
def retry_course_training_run(course_id: str, principal: Principal = Depends(require_admin)) -> RetryTrainingRunResponse:
    """Retire this course's stale run and queue a replacement for the same data.

    The recovery path for a run the application still believes is active when
    it is not — a job the cluster finished without a completion callback ever
    reaching PostgreSQL. Nothing else can clear that state: the run will not
    finish, and while it is outstanding `canQueueTraining` correctly refuses to
    queue another.

    The previous run is retired, never removed. It stays in the course's
    training history as a terminal run carrying its Slurm job id and its
    reason, `"Superseded by admin retry"`, because an operator asking what this
    course was waiting on must still be able to find the answer.

    The dataset is carried across untouched. No export is rerun, no split is
    recomputed and no approved example is read, so a retry after a fix to the
    training code trains the corrected code on exactly the data the professor
    already approved.

    Everything happens in one transaction, which takes the model request row
    `FOR UPDATE` before it decides anything. A double-clicked button or a
    second admin therefore cannot produce two new runs: the second call waits,
    then sees the freshly queued replacement and is refused with 409.
    """
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    def work(connection):
        if not course_exists(connection, safe_course_id):
            raise HTTPException(
                status_code=404, detail=f'Course "{safe_course_id}" was not found.'
            )
        return retry_training_run(connection, safe_course_id)

    try:
        with translate_db_errors("retrying a training run"):
            with db_connection() as connection:
                result = work(connection)
    except RetryNotEligibleError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    except ActiveTrainingRunError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    created = result["run"]
    superseded = result["superseded"] or {}
    updated_request = result["request"] or {}

    return RetryTrainingRunResponse(
        courseId=safe_course_id,
        runId=created["runId"],
        run=public_training_run(created),
        supersededRunId=superseded.get("runId", ""),
        supersededRun=public_training_run(superseded),
        requestStatus=updated_request.get("status"),
    )


def _fact_inventory_response(
    course_id: str, inventory: dict
) -> FactInventoryResponse:
    return FactInventoryResponse(
        courseId=course_id,
        model=inventory["model"],
        factCount=inventory["factCount"],
        droppedCount=inventory["droppedCount"],
        duplicatesRemoved=inventory.get("duplicatesRemoved", 0),
        fallbackUsed=inventory["fallbackUsed"],
        cached=bool(inventory.get("cached")),
        countsByScope=inventory["countsByScope"],
        countsByKind=inventory["countsByKind"],
        countsBySeries=inventory.get("countsBySeries", {}),
        facts=[FactInventoryItem(**fact) for fact in inventory["facts"]],
    )


def _fact_inventory_building(course_id: str, started_at: str | None) -> JSONResponse:
    body = FactInventoryBuildingResponse(courseId=course_id, startedAt=started_at)
    return JSONResponse(status_code=202, content=body.model_dump(by_alias=True))


@app.post(
    "/api/courses/{course_id}/facts/inventory",
    response_model=FactInventoryResponse,
    responses={
        202: {
            "model": FactInventoryBuildingResponse,
            "description": "wait=false and the inventory is still being built.",
        }
    },
)
async def get_course_fact_inventory(
    course_id: str,
    body: FactInventoryRequest | None = None,
    principal: Principal = Depends(require_admin),
) -> FactInventoryResponse:
    """Build or reuse an inspectable global fact inventory for a course syllabus.

    Extraction-only: this DOES NOT generate starter seeds. Shares the same
    per-course cache as starter generation. Pass forceRefresh to rebuild.

    A rebuild is every batch of the syllabus through the local model on the
    CPU: minutes for a short syllabus, hours for a long one, and nothing a
    browser should hold a socket open for. So the request has two modes.

    `wait: true` (the default, and what scripts have always had) blocks until
    the inventory exists. `wait: false` never blocks: a valid cache answers
    200 at once; otherwise the build is started — or joined, if one is already
    running — and the answer is 202 with `status: "building"`. Polling the same
    call (without `forceRefresh`, which would start over each time) returns 202
    while it runs, 200 when it is done, and 503 once if it failed, after which
    the next call starts a fresh build. Concurrent callers never start a
    second build for the same course in either mode.
    """
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    request = body or FactInventoryRequest()
    storage = get_course_artifact_storage()
    index_data = storage.load_index(safe_course_id)
    if index_data is None:
        raise HTTPException(
            status_code=404,
            detail="Course syllabus index was not found.",
        )

    raw_chunks = index_data.get("chunks", [])
    if not isinstance(raw_chunks, list) or not raw_chunks:
        raise HTTPException(
            status_code=404,
            detail=f'No syllabus chunks found for course "{safe_course_id}".',
        )

    if not request.wait:
        if not request.force_refresh:
            cached = peek_fact_inventory(
                course_id=safe_course_id, raw_chunks=raw_chunks, storage=storage
            )
            if cached is not None:
                return _fact_inventory_response(safe_course_id, cached)

        status = fact_inventory_build_status(safe_course_id)
        if status["building"]:
            return _fact_inventory_building(safe_course_id, status["startedAt"])

        failure = take_fact_inventory_build_error(safe_course_id)
        if failure is not None:
            raise HTTPException(
                status_code=503,
                detail=f"The fact inventory could not be built: {failure}",
            )

        start_fact_inventory_build(
            course_id=safe_course_id, raw_chunks=raw_chunks, storage=storage
        )
        started = fact_inventory_build_status(safe_course_id)
        return _fact_inventory_building(safe_course_id, started["startedAt"])

    inventory = await load_or_build_fact_inventory(
        course_id=safe_course_id,
        raw_chunks=raw_chunks,
        storage=storage,
        force_refresh=request.force_refresh,
    )
    return _fact_inventory_response(safe_course_id, inventory)


@app.post(
    "/api/courses/{course_id}/facts/allocation",
    response_model=FactAllocationResponse,
)
async def get_course_fact_allocation(
    course_id: str,
    body: FactAllocationRequest | None = None,
    principal: Principal = Depends(require_admin),
) -> FactAllocationResponse:
    """Build/reuse fact inventory and allocate question slots (inspection).

    Allocation-only: this DOES NOT generate starter seeds, does not persist
    seeds, and is not wired into the live starter-generation pipeline.
    """
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    request = body or FactAllocationRequest()
    target_count = request.target_count

    storage = get_course_artifact_storage()
    index_data = storage.load_index(safe_course_id)
    if index_data is None:
        raise HTTPException(
            status_code=404,
            detail="Course syllabus index was not found.",
        )

    raw_chunks = index_data.get("chunks", [])
    if not isinstance(raw_chunks, list) or not raw_chunks:
        raise HTTPException(
            status_code=404,
            detail=f'No syllabus chunks found for course "{safe_course_id}".',
        )

    inventory = await load_or_build_fact_inventory(
        course_id=safe_course_id,
        raw_chunks=raw_chunks,
        storage=storage,
        force_refresh=request.force_refresh,
    )
    allocation = allocate_slots(
        inventory["facts"],
        target_count=target_count,
    )
    summary = allocation["summary"]

    return FactAllocationResponse(
        courseId=safe_course_id,
        model=inventory["model"],
        factCount=inventory["factCount"],
        droppedCount=inventory["droppedCount"],
        duplicatesRemoved=inventory.get("duplicatesRemoved", 0),
        fallbackUsed=inventory["fallbackUsed"],
        facts=[FactInventoryItem(**fact) for fact in inventory["facts"]],
        allocations=[
            FactAllocationItem(**item) for item in allocation["allocations"]
        ],
        summary=FactAllocationSummary(
            targetCount=summary["targetCount"],
            allocatedSlots=summary["allocatedSlots"],
            byScope=summary["byScope"],
            byKind=summary["byKind"],
            bySeries=summary["bySeries"],
            skippedFacts=[
                FactAllocationSkippedFact(**item)
                for item in summary["skippedFacts"]
            ],
            cappedFacts=[
                FactAllocationCappedFact(**item) for item in summary["cappedFacts"]
            ],
            caps=summary["caps"],
            courseWideAllocated=summary["courseWideAllocated"],
            courseWideReserve=summary["courseWideReserve"],
        ),
        ranking=[
            FactAllocationRankingItem(**item) for item in allocation["ranking"]
        ],
    )


def _course_seed_records(course_id: str) -> list[dict]:
    """Every stored seed for one course, newest first.

    One connection, one read, course-scoped by the repository. Replaces the
    node fetch these routes used to do: the shape they consume — a list of
    records each carrying its own `id` — is unchanged, so review, quality
    inspection, and the training export all kept their parsing.
    """
    with translate_db_errors("loading course seeds"):
        with db_connection() as connection:
            return list_seeds(connection, course_id)


@app.get(
    "/api/courses/{course_id}/seeds",
    response_model=CourseSeedListResponse,
)
async def list_course_seeds(course_id: str, principal: Principal = Depends(require_course_access)) -> CourseSeedListResponse:
    """List one course's stored seeds for review."""
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    seeds = _course_seed_records(safe_course_id)
    # A participant gets the student projection: reviewed examples plus their
    # own contributions, without review detail. Staff get every record.
    participant = principal.participant_for(safe_course_id)
    if participant is not None and not principal.can_staff_course(safe_course_id):
        seeds = seeds_for_participant(seeds, participant.participant_id)
    return CourseSeedListResponse(
        courseId=safe_course_id,
        count=len(seeds),
        seeds=[SeedReviewRecord(**seed) for seed in seeds],
    )


@app.post(
    "/api/courses/{course_id}/seeds/{seed_id}/review",
    response_model=SeedReviewResponse,
)
async def review_course_seed(
    course_id: str,
    seed_id: str,
    body: SeedReviewRequest,
    principal: Principal = Depends(require_course_staff),
) -> SeedReviewResponse:
    """Approve, reject, or edit one seed. Edits preserve grounding provenance."""
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    status = body.review_status.strip().lower()
    if status not in REVIEW_STATUSES:
        raise HTTPException(
            status_code=422,
            detail=f"reviewStatus must be one of {sorted(REVIEW_STATUSES)}.",
        )

    # `review_seed` applies the same `apply_seed_review` rules the `/api/db`
    # route uses, so the two paths cannot drift apart on provenance: the first
    # edit snapshots originalQuestion/originalAnswer, `edited` survives a later
    # approval, and grounding fields are preserved either way.
    #
    # An administrator's decision is audited in the same transaction, because
    # an administrator reviews any course without holding a membership in it.
    # A professor's decision on their own course is ordinary course work and
    # leaves no audit row.
    def work(connection):
        stored = review_seed(
            connection,
            safe_course_id,
            seed_id,
            review_status=status,
            question=body.question,
            answer=body.answer,
            review_notes=body.review_notes,
        )
        if stored is not None and principal.is_admin and principal.user is not None:
            db_admin_actions.record_seed_review(
                connection,
                actor_user_id=principal.user.user_id,
                actor_role=principal.user.role,
                course_id=safe_course_id,
                seed_id=seed_id,
                review_status=status,
                text_edited=body.question is not None or body.answer is not None,
                notes_changed=body.review_notes is not None,
            )
        return stored

    try:
        with translate_db_errors("reviewing a seed"):
            with db_connection() as connection:
                stored = work(connection)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    if stored is None:
        raise HTTPException(status_code=404, detail=f'Seed "{seed_id}" was not found.')

    return SeedReviewResponse(
        courseId=safe_course_id,
        seedId=seed_id,
        seed=SeedReviewRecord(**stored),
    )


@app.post(
    "/api/courses/{course_id}/seeds/quality-check",
    response_model=SeedQualityCheckResponse,
)
async def quality_check_course_seeds(
    course_id: str,
    body: SeedQualityCheckRequest | None = None,
    principal: Principal = Depends(require_admin),
) -> SeedQualityCheckResponse:
    """Inspect a course's stored seeds for coverage and quality flags."""
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    request = body or SeedQualityCheckRequest()
    seeds = _course_seed_records(safe_course_id)
    if request.review_statuses:
        allowed = {
            item.strip().lower()
            for item in request.review_statuses
            if isinstance(item, str) and item.strip()
        }
        seeds = [
            seed for seed in seeds if resolve_review_status(seed) in allowed
        ]

    report = inspect_seed_dataset(seeds)
    return SeedQualityCheckResponse(courseId=safe_course_id, report=report)


@app.post(
    "/api/courses/{course_id}/seeds/export-approved",
    response_model=SeedExportApprovedResponse,
)
async def export_approved_course_seeds(
    course_id: str,
    body: SeedExportApprovedRequest | None = None,
    principal: Principal = Depends(require_admin),
) -> SeedExportApprovedResponse:
    """Export approved-only JSONL + metadata under data/exports/{courseId}/."""
    del body  # reserved; approved-only is always enforced
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    await run_in_threadpool(_refuse_while_training_run_active, safe_course_id)
    seeds = _course_seed_records(safe_course_id)
    try:
        summary = export_approved_seeds(course_id=safe_course_id, seeds=seeds)
    except FinetuneJsonlValidationError as exc:
        raise HTTPException(status_code=422, detail=public_message(exc)) from exc
    # The summary written to disk keeps the absolute paths it always had; only
    # the copy that leaves over HTTP is made repository-relative.
    return SeedExportApprovedResponse(
        courseId=safe_course_id, summary=public_export_summary(summary)
    )


@app.get(
    "/api/courses/{course_id}/seeds/approved-export-status",
    response_model=ApprovedExportStatusResponse,
)
async def get_approved_export_status(course_id: str, principal: Principal = Depends(require_admin)) -> ApprovedExportStatusResponse:
    """Report whether approved-finetune.jsonl exists for this course."""
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    status = public_export_status(approved_export_status(safe_course_id))
    return ApprovedExportStatusResponse(
        courseId=status["courseId"],
        exists=status["exists"],
        exportPath=status["exportPath"],
        exampleCount=status["exampleCount"],
        sourceFile=status["sourceFile"],
    )


@app.get("/api/training/launch-capability", response_model=TrainingLaunchCapabilityResponse)
def training_launch_capability(principal: Principal = Depends(require_admin)) -> TrainingLaunchCapabilityResponse:
    """Report whether this backend can submit a training job.

    Lets the admin UI show an honest disabled state instead of offering a
    button that cannot work on this host.
    """
    capability = describe_capability()
    return TrainingLaunchCapabilityResponse(
        enabled=capability.enabled, reason=capability.reason
    )


@app.post(
    "/api/courses/{course_id}/training/launch",
    response_model=TrainingLaunchResponse,
)
def launch_course_training(
    course_id: str,
    body: TrainingLaunchRequest | None = None,
    principal: Principal = Depends(require_admin),
) -> TrainingLaunchResponse:
    """Sync one course's prepared dataset and submit its QLoRA job.

    The whole infrastructure boundary lives behind this endpoint: the browser
    never runs ssh, rsync, or sbatch. Everything is scoped to `course_id`, and
    the underlying scripts refuse to touch another course's export or the live
    inference adapter.
    """
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    mode = (body.mode if body is not None else "full") or "full"

    try:
        result = launch_training(safe_course_id, mode=mode)
    except LaunchDisabledError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except LaunchValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except LaunchExecutionError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return TrainingLaunchResponse(
        courseId=safe_course_id,
        jobId=result.job_id,
        mode=result.mode,
        submittedAt=result.submitted_at,
        trainCount=result.train_count,
        validationCount=result.validation_count,
    )


@app.post(
    "/api/courses/{course_id}/seeds/prepare-training-split",
    response_model=PrepareTrainingSplitResponse,
)
async def prepare_course_training_split(
    course_id: str,
    body: PrepareTrainingSplitRequest | None = None,
    principal: Principal = Depends(require_admin),
) -> PrepareTrainingSplitResponse:
    """Create deterministic train/validation split from approved-finetune.jsonl."""
    try:
        safe_course_id = assert_valid_course_id(course_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    split_seed = DEFAULT_SPLIT_SEED
    if body is not None and body.split_seed is not None:
        split_seed = int(body.split_seed)

    await run_in_threadpool(_refuse_while_training_run_active, safe_course_id)
    try:
        summary = await prepare_training_split(
            safe_course_id,
            split_seed=split_seed,
        )
    except TrainingSplitError as exc:
        raise HTTPException(status_code=422, detail=public_message(exc)) from exc
    # `manifest.json` on disk is unchanged — the cluster worker verifies against
    # it — and this is the browser's copy of the same summary.
    return PrepareTrainingSplitResponse(
        courseId=safe_course_id, summary=public_export_summary(summary)
    )
