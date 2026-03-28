#!/usr/bin/env bash
# Spustit na RPi jako normální uživatel (ne root), sudo se volá samo kde je potřeba
set -e

VENV_DIR="$(cd "$(dirname "$0")/.." && pwd)/.venv"

echo "==> Vytváření virtualenv v $VENV_DIR..."
python3 -m venv "$VENV_DIR"

echo "==> Instalace Python závislostí..."
"$VENV_DIR/bin/pip" install --upgrade pip -q
"$VENV_DIR/bin/pip" install -r requirements.txt

echo "==> Nastavení systemd service..."
sudo cp systemd/senzor_hub.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable senzor_hub

echo "==> Hotovo. Spusť: sudo systemctl start senzor_hub"
