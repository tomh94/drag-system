import logging
import uvicorn

from config.settings import settings

logging.basicConfig(level=logging.INFO)

if __name__ == "__main__":
    uvicorn.run(
        "server.app:app",
        host="0.0.0.0",
        port=settings.server_port,
        reload=False,
        log_level="info",
    )
