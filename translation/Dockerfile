FROM node:24-trixie-slim AS python-base

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates python3-venv libgl1 libglib2.0-0t64 libxkbcommon0 \
      libegl1 libdbus-1-3 libfontconfig1 libgomp1 fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" HOME=/tmp PYTHONDONTWRITEBYTECODE=1 \
    QT_QPA_PLATFORM=offscreen OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1
FROM python-base AS build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential python3-dev
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt

FROM python-base
COPY --from=build /opt/venv /opt/venv
WORKDIR /app
COPY worker.py comic_page.py reading-order.js order.cjs /app/translation/
