# Build context is the repo root: docker compose -f bot/docker-compose.yml up
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg fonts-noto-cjk libgl1 libglib2.0-0 libegl1 libgles2 curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY bot/requirements.txt /app/bot/requirements.txt
RUN pip install --no-cache-dir -r /app/bot/requirements.txt
# PoseLandmarker model (public Google storage)
RUN curl -fsSL -o /app/pose_landmarker_full.task \
      https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task
ENV POSE_MODEL_PATH=/app/pose_landmarker_full.task \
    BOT_DATA_DIR=/app/bot/data \
    PYTHONUNBUFFERED=1
COPY shared /app/shared
COPY scripts /app/scripts
COPY bot /app/bot
WORKDIR /app/bot
CMD ["python", "main.py"]
