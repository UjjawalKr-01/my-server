import socket
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit, unquote

HOST = "0.0.0.0"
PORT = 8000
CLIENT_TIMEOUT = 5
MAX_CLIENTS = 100
slots = threading.BoundedSemaphore(MAX_CLIENTS)
WWW_ROOT = (Path(__file__).parent / "www").resolve()

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
}


def build_response(status, body, content_type="text/html; charset=utf-8",
                   head_only=False, extra=""):
    if isinstance(body, str):
        body = body.encode("utf-8")
    headers = (
        f"HTTP/1.1 {status}\r\n"
        f"Content-Type: {content_type}\r\n"
        f"Content-Length: {len(body)}\r\n"
        "X-Content-Type-Options: nosniff\r\n"
        "Connection: close\r\n"
        f"{extra}"
        "\r\n"
    )
    return headers.encode("utf-8") + (b"" if head_only else body)


def resolve_file(target):
    """Map a URL to a file inside www/, or return None if it is not allowed."""
    path = unquote(urlsplit(target).path)
    if "\x00" in path:
        return None
    if path.endswith("/"):
        path += "index.html"
    candidate = (WWW_ROOT / path.lstrip("/")).resolve()
    if not candidate.is_relative_to(WWW_ROOT):
        return None  # path traversal attempt
    if any(part.startswith(".") for part in candidate.relative_to(WWW_ROOT).parts):
        return None  # hidden files
    if candidate.is_file():
        return candidate
    return None


def read_request(client_socket):
    """Read until the blank line that ends the headers, within one total deadline."""
    deadline = time.monotonic() + CLIENT_TIMEOUT
    data = b""
    while b"\r\n\r\n" not in data:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise socket.timeout
        client_socket.settimeout(remaining)
        chunk = client_socket.recv(4096)
        if not chunk:
            break
        data += chunk
        if len(data) > 65536:
            break
    client_socket.settimeout(CLIENT_TIMEOUT)  # fresh timeout for sending the reply
    return data.decode("utf-8", errors="replace")


def get_header(request, name):
    """Return the value of one request header, or None if it is missing."""
    for line in request.split("\r\n")[1:]:
        key, _, value = line.partition(":")
        if key.strip().lower() == name.lower():
            return value.strip()
    return None


def handle_client(client_socket, client_address):
    try:
        request = read_request(client_socket)
        if not request:
            return

        request_line = request.split("\r\n")[0]
        parts = request_line.split(" ")
        if len(parts) != 3:
            client_socket.sendall(build_response("400 Bad Request", "<h1>400 Bad Request</h1>"))
            return

        method, target, version = parts
        print(f"{client_address[0]} {method} {target}")
        head_only = method == "HEAD"

        if method not in ("GET", "HEAD"):
            response = build_response("405 Method Not Allowed",
                                      "<h1>405 Method Not Allowed</h1>",
                                      extra="Allow: GET, HEAD\r\n")
        else:
            file_path = resolve_file(target)
            if file_path is None:
                response = build_response("404 Not Found", "<h1>404 Not Found</h1>",
                                          head_only=head_only)
            else:
                try:
                    info = file_path.stat()
                    etag = f'"{info.st_mtime_ns:x}-{info.st_size:x}"'
                    cache_headers = f"ETag: {etag}\r\nCache-Control: no-cache\r\n"
                    if get_header(request, "If-None-Match") == etag:
                        response = ("HTTP/1.1 304 Not Modified\r\n"
                                    f"{cache_headers}"
                                    "Connection: close\r\n\r\n").encode("utf-8")
                    else:
                        content_type = MIME_TYPES.get(file_path.suffix.lower(),
                                                      "application/octet-stream")
                        response = build_response("200 OK", file_path.read_bytes(),
                                                  content_type, head_only,
                                                  extra=cache_headers)
                except OSError:
                    response = build_response("500 Internal Server Error",
                                              "<h1>500 Internal Server Error</h1>",
                                              head_only=head_only)

        client_socket.sendall(response)
    except socket.timeout:
        print(f"{client_address[0]} timed out (limit {CLIENT_TIMEOUT}s)")
    except OSError as error:
        print(f"{client_address[0]} connection error: {error}")
    finally:
        client_socket.close()

def serve_and_release(client_socket, client_address):
    try:
        handle_client(client_socket, client_address)
    finally:
        slots.release()


def reject_client(client_socket):
    try:
        client_socket.settimeout(1)
        client_socket.sendall(build_response("503 Service Unavailable",
                                             "<h1>503 Server Busy</h1>"))
    except OSError:
        pass
    finally:
        client_socket.close()
server_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server_socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
server_socket.bind((HOST, PORT))
server_socket.listen(50)
print(f"Serving {WWW_ROOT} on {HOST}:{PORT} ...")

while True:
    client_socket, client_address = server_socket.accept()
    if not slots.acquire(blocking=False):
        print(f"{client_address[0]} rejected (server full)")
        reject_client(client_socket)
        continue
    thread = threading.Thread(target=serve_and_release,
                              args=(client_socket, client_address), daemon=True)
    thread.start()