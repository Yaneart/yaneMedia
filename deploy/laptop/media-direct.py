import asyncio
import ipaddress
import os
import socket
from pathlib import Path


SOCKET_PATH = Path('/run/media-egress/direct.sock')
INTERFACE = os.environ['MEDIA_EGRESS_INTERFACE'].encode() + b'\0'


async def relay(reader, writer):
    while data := await reader.read(65536):
        writer.write(data)
        await writer.drain()


async def handle(client_reader, client_writer):
    upstream_writer = None
    try:
        async with asyncio.timeout(2):
            headers = await client_reader.readuntil(b'\r\n\r\n')
            method, authority, version = headers.split(b'\r\n', 1)[0].decode('ascii').split()
            host, port = authority.rsplit(':', 1)
            address = ipaddress.IPv4Address(host)
            if (method != 'CONNECT' or version != 'HTTP/1.1' or port not in {'80', '443'}
                    or not address.is_global or address.is_multicast or address.is_reserved):
                raise ValueError('Invalid CONNECT target')

            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as upstream:
                upstream.setblocking(False)
                upstream.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, INTERFACE)
                await asyncio.get_running_loop().sock_connect(upstream, (str(address), int(port)))
                upstream_reader, upstream_writer = await asyncio.open_connection(sock=upstream.dup())
    except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        client_writer.write(b'HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
    else:
        client_writer.write(b'HTTP/1.1 200 Connection Established\r\n\r\n')
        tasks = (
            asyncio.create_task(relay(client_reader, upstream_writer)),
            asyncio.create_task(relay(upstream_reader, client_writer)),
        )
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            upstream_writer.close()
    finally:
        client_writer.close()


async def main():
    os.umask(0o077)
    SOCKET_PATH.unlink(missing_ok=True)
    async with await asyncio.start_unix_server(handle, SOCKET_PATH, limit=8192) as server:
        await server.serve_forever()


asyncio.run(main())
