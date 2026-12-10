FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Run as a non-root user in production
RUN useradd -m -u 10001 patwin && chown -R patwin:patwin /app
USER patwin

EXPOSE 8000

# The FastAPI instance is defined in server.py as "app".
CMD ["sh", "-c", "uvicorn server:app --host 0.0.0.0 --port ${PORT:-8000}"]
