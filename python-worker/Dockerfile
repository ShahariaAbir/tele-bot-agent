FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8080 PIP_NO_CACHE_DIR=1
WORKDIR /worker
RUN addgroup --system worker && adduser --system --ingroup worker worker
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY --chown=worker:worker server.py safe_runner.py ./
USER worker
EXPOSE 8080
CMD ["python", "server.py"]
