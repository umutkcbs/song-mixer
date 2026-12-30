#!/bin/sh
# Çift tıklayınca birleşik Synt Mikser'i başlatır ve tarayıcıda açar.
cd "$(dirname "$0")"
if [ -x ".venv/bin/python" ]; then
  exec .venv/bin/python server.py --open
elif [ -x "mixer/.venv/bin/python" ]; then
  exec mixer/.venv/bin/python server.py --open
else
  exec /usr/bin/python3 server.py --open
fi
