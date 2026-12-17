FROM python:3.12-slim-bookworm
LABEL org.opencontainers.image.title="TurnGuard inference service" \
      org.opencontainers.image.source="https://github.com/zhangbeibei19920522-boop/prompt-studio" \
      io.cicada.turnguard.upstream-revision="11b3a634d858ea3e4ae5453600b7463a9e5f793c"
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 libsndfile1 \
    && rm -rf /var/lib/apt/lists/*
COPY provision.py upstream.lock.json upstream.tar.gz requirements.txt /build/turnguard/
RUN python /build/turnguard/provision.py extract \
    && python -m venv /opt/acoustic \
    && /opt/acoustic/bin/pip install --no-cache-dir numpy==1.26.4 onnxruntime==1.23.2 scipy==1.14.1 soundfile==0.13.1 PyYAML==6.0.2 \
    && python -m venv /opt/semantic \
    && /opt/semantic/bin/pip install --no-cache-dir numpy==2.5.2 onnxruntime==1.23.2 tokenizers==0.22.2 \
    && python -m venv /opt/turnguard/experiments/turnguard/candidates/efficientat/.venv \
    && /opt/turnguard/experiments/turnguard/candidates/efficientat/.venv/bin/pip install --no-cache-dir numpy==1.26.4 scipy==1.14.1 soundfile==0.13.1 PyYAML==6.0.2 \
    && /opt/turnguard/experiments/turnguard/candidates/efficientat/.venv/bin/pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.2.2 torchaudio==2.2.2 torchvision==0.17.2 \
    && /opt/acoustic/bin/python /build/turnguard/provision.py acquire \
    && python /build/turnguard/provision.py seal \
    && pip install --no-cache-dir -r /build/turnguard/requirements.txt
WORKDIR /app
# Inference runs without the optional LiveKit SDK.
COPY prompt_turnguard/turnguard.py prompt_turnguard/turnguard_pool.py prompt_turnguard/turnguard_service.py prompt_turnguard/turnguard_worker.py /app/prompt_turnguard/
COPY turnguard_load_test.py /app/turnguard_load_test.py
ENV CDM_TURNGUARD_WORKSPACE=/opt/turnguard CDM_TURNGUARD_PYTHON=/opt/acoustic/bin/python CDM_TURNGUARD_SEMANTIC_PYTHON=/opt/semantic/bin/python
ENV HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 OMP_NUM_THREADS=1
# Upstream acquisition atomically renames a root-owned mkdtemp directory (0700).
# Public, immutable model assets must also be readable by the runtime UID.
RUN chmod -R a+rX /opt/turnguard/runtime/cache/turnguard/models
USER 10001:10001
RUN cd /opt/turnguard \
    && PYTHONPATH=/opt/turnguard/experiments/turnguard/src /opt/turnguard/experiments/turnguard/candidates/efficientat/.venv/bin/python -c 'import sys; from turnguard_realtime.efficientat_worker import main; sys.argv = ["preflight", "/opt/turnguard"]; main()' </dev/null \
    && /opt/acoustic/bin/python -c 'import runpy, sys; sys.argv = ["preflight", "acoustic", "/opt/turnguard"]; runpy.run_path("/app/prompt_turnguard/turnguard_worker.py")["main"]()' </dev/null \
    && /opt/semantic/bin/python -c 'import runpy, sys; sys.argv = ["preflight", "semantic", "/opt/turnguard"]; runpy.run_path("/app/prompt_turnguard/turnguard_worker.py")["main"]()' </dev/null
EXPOSE 8090
CMD ["python", "-m", "prompt_turnguard.turnguard_service"]
