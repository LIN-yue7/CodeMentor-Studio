FROM node:22-bookworm-slim AS ui
WORKDIR /build
COPY workbench-web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY workbench-web/ ./
RUN npm run build

FROM python:3.11-slim-bookworm
WORKDIR /studio
COPY requirements-lock.txt .
RUN pip install --no-cache-dir -r requirements-lock.txt && useradd --system --create-home studio
COPY app/ app/
COPY knowledge_base/ knowledge_base/
COPY --from=ui /build/dist workbench-web/dist
RUN mkdir -p data/library examples && chown -R studio:studio data examples
USER studio
EXPOSE 8780
HEALTHCHECK CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8780/api/health', timeout=3)"
CMD ["python","-m","uvicorn","app.workbench:app","--host","0.0.0.0","--port","8780","--limit-concurrency","32"]
