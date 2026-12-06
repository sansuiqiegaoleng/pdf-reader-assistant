"""Run Uvicorn on a private loopback socket owned by the Java launcher."""
import os
import socket
import sys
from threading import Thread

import uvicorn

from app import app


def main():
    server = uvicorn.Server(uvicorn.Config(
        app, host="127.0.0.1", access_log=False, ws="none", timeout_graceful_shutdown=3,
    ))

    def watch_parent():
        try:
            os.read(sys.stdin.fileno(), 1)
        finally:
            server.should_exit = True

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        print(f"PDF_READER_MODEL_PORT={listener.getsockname()[1]}", flush=True)
        Thread(target=watch_parent, name="reader-parent", daemon=True).start()
        server.run(sockets=[listener])


if __name__ == "__main__":
    main()
