"""Run pinned pip directly from a verified wheel, without ensurepip."""

import asyncio
import hashlib
import http.client
from pathlib import Path
import tempfile
import urllib.error
import urllib.request


WHEEL_URL = ('https://files.pythonhosted.org/packages/81/58/267b69da183283de67d6f1567dca30b7725f556a5a96451a096e426097e4/'
             'pip-26.3.1-py3-none-any.whl')
WHEEL_SIZE = 1951159
WHEEL_SHA256 = '5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb'


class PipDownloadError(Exception):
    pass


async def pip_argv(python, downloads):
    # If setup is cancelled, a retry gets its own path even while this thread exits.
    staging = Path(tempfile.mkdtemp(dir=downloads))
    wheel = staging / WHEEL_URL.rsplit('/', 1)[1]

    def download():
        digest = hashlib.sha256()
        size = 0
        try:
            with wheel.open('xb') as output, urllib.request.urlopen(WHEEL_URL, timeout=30) as response:
                while chunk := response.read1(65536):
                    size += len(chunk)
                    if size > WHEEL_SIZE:
                        break
                    output.write(chunk)
                    digest.update(chunk)
        except urllib.error.HTTPError:
            raise PipDownloadError('engine-install-failed') from None
        except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.HTTPException):
            raise PipDownloadError('no-network') from None
        if size != WHEEL_SIZE or digest.hexdigest() != WHEEL_SHA256:
            raise PipDownloadError('engine-install-failed')

    await asyncio.to_thread(download)
    return [str(python), '-I', '-B', str(wheel / 'pip')]
